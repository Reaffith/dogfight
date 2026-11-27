import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { type EventLoopUtilization, monitorEventLoopDelay, performance } from "node:perf_hooks";
import { pipeline } from "node:stream/promises";
import { type ArenaId, isArenaId } from "@dogfight/shared/sim/arenas.ts";
import { z } from "zod";
import type { ServerConfig } from "./config.ts";
import { devFaults } from "./dev-faults.ts";
import { errorCode, listReplays, replayFile } from "./log/replay.ts";
import type { Logger } from "./logger.ts";
import type { Match } from "./match.ts";
import type { Metrics } from "./metrics.ts";
import { ARENAS, type Room, RoomError, type RoomManager } from "./rooms.ts";
import { serveStatic } from "./static.ts";
import type { Player, ServerStats } from "./ws.ts";

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Res = ServerResponse<IncomingMessage>;

const BODY_LIMIT = 1024; // bytes: a room name and an arena, nothing more
const BotsBody = z.object({ count: z.number().int().min(1).max(8) });

function sendJson(
  res: Res,
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-store",
    ...headers,
  });
  res.end(data);
}

/** Reads a JSON body, refusing anything that is not JSON or is larger than `limit` bytes. */
export async function readJsonBody(req: IncomingMessage, limit = BODY_LIMIT): Promise<unknown> {
  if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
    throw new HttpError(415, "expected application/json");
  }
  if (Number(req.headers["content-length"]) > limit)
    throw new HttpError(413, `body over ${limit} bytes`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const data of req) {
    const chunk: Buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    size += chunk.length;
    if (size > limit) throw new HttpError(413, `body over ${limit} bytes`); // stop reading: no buffering past the cap
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}

/** POST /api/rooms body: a zod schema per request, because the limit comes from the config. */
function newRoomSchema(maxPlayers: number) {
  return z.object({
    name: z
      .string("name: 1..32 characters")
      .trim()
      // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
      .regex(/^[^\u0000-\u001f]*$/, "name: 1..32 characters")
      .min(1, "name: 1..32 characters")
      .max(32, "name: 1..32 characters"),
    arena: z
      .string()
      .refine(isArenaId, `arena: one of ${ARENAS.join(", ")}`)
      .default("classic"),
    maxPlayers: z
      .number(`maxPlayers: 2..${maxPlayers}`)
      .int(`maxPlayers: 2..${maxPlayers}`)
      .min(2, `maxPlayers: 2..${maxPlayers}`)
      .max(maxPlayers, `maxPlayers: 2..${maxPlayers}`)
      .default(maxPlayers),
  });
}

function validateNewRoom(
  body: unknown,
  maxPlayers: number,
): { name: string; arena: ArenaId; maxPlayers: number } {
  if (body === null || typeof body !== "object" || Array.isArray(body))
    throw new HttpError(400, "expected an object");
  const parsed = newRoomSchema(maxPlayers).safeParse(body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "invalid room");
  const { name, arena, maxPlayers: players } = parsed.data;
  if (!isArenaId(arena)) throw new HttpError(400, `arena: one of ${ARENAS.join(", ")}`);
  return { name, arena, maxPlayers: players };
}

/** Busy-waits on purpose (DEMO_ENDPOINTS only): shows what a blocking handler does to everyone else. */
function busyWait(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // the whole process — every socket, timer and request — waits here
  }
}

/**
 * Streams a match log to the client. `mode` exists only for the Lab 4 backpressure demonstration:
 *   pipeline (default)  reads as fast as the client accepts — memory stays flat
 *   readfile            reads the whole file into memory first
 *   nobackpressure      writes every chunk and ignores res.write()'s `false` — the buffer grows
 */
async function sendReplay(res: Res, file: string, mode: string | null): Promise<void> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new HttpError(404, "no such replay");
  res.writeHead(200, {
    "content-type": "application/x-ndjson",
    "content-length": info.size,
    "cache-control": "no-store",
  });
  if (mode === "readfile") {
    res.end(await readFile(file));
    return;
  }
  if (mode === "nobackpressure") {
    await new Promise<void>((resolve, reject) => {
      const input = createReadStream(file);
      input.on("data", (chunk) => res.write(chunk)); // the return value is ignored on purpose
      input.on("end", () => res.end(resolve));
      input.on("error", reject);
    });
    return;
  }
  try {
    await pipeline(createReadStream(file), res);
  } catch (err) {
    if (errorCode(err) !== "ERR_STREAM_PREMATURE_CLOSE") throw err; // the client went away mid-download: fine
  }
}

export function createHttpHandler({
  config,
  rooms,
  log,
  stats,
  metrics,
  ready,
  matchFor,
}: {
  config: ServerConfig;
  rooms: RoomManager<Player>;
  log: Logger;
  stats: ServerStats;
  metrics: Metrics;
  ready: () => boolean;
  matchFor: (room: Room<Player>) => Match;
}): (req: IncomingMessage, res: Res) => Promise<void> {
  const faults = config.devFaults ? devFaults(config.staticDir) : null;
  const loopDelay = monitorEventLoopDelay({ resolution: 10 });
  loopDelay.enable();
  const started = Date.now();

  // event-loop utilization since the previous /health: the share of time the loop was busy
  let lastElu: EventLoopUtilization = performance.eventLoopUtilization();
  function health(reset: boolean) {
    const elu = performance.eventLoopUtilization(lastElu);
    lastElu = performance.eventLoopUtilization();
    const mem = process.memoryUsage();
    // the histogram includes the 10 ms sampling resolution itself; report the delay beyond it
    const ms = (ns: number) => Math.max(0, Math.round((ns / 1e6 - 10) * 100) / 100);
    const body = {
      status: "ok",
      version: config.version,
      commit: config.commit,
      ready: ready(),
      uptimeS: Math.round((Date.now() - started) / 1000),
      rooms: rooms.size,
      players: rooms.players,
      connections: stats.connections,
      droppedMessages: stats.dropped,
      memory: { rss: mem.rss, heapUsed: mem.heapUsed, external: mem.external },
      eventLoopDelayMs: {
        p50: ms(loopDelay.percentile(50)),
        p99: ms(loopDelay.percentile(99)),
        max: ms(loopDelay.max),
      },
      eventLoopUtilization: Math.round(elu.utilization * 1000) / 1000,
    };
    if (reset) loopDelay.reset();
    return body;
  }

  async function route(req: IncomingMessage, res: Res, url: URL): Promise<void> {
    const { pathname } = url;
    const method = req.method;
    // Lab 8. Liveness: the process answers (a frozen event loop doesn't — that is the point).
    // Readiness: it can take players now — 503 while starting or shutting down, so the platform
    // sends nobody new. Metrics: Prometheus text.
    if (pathname === "/health") return sendJson(res, 200, health(url.searchParams.has("reset")));
    if (pathname === "/ready") {
      const ok = ready();
      return sendJson(res, ok ? 200 : 503, { ready: ok, version: config.version });
    }
    if (pathname === "/metrics" && method === "GET") {
      const body = await metrics.text();
      res.writeHead(200, {
        "content-type": metrics.register.contentType,
        "content-length": Buffer.byteLength(body),
        "cache-control": "no-store",
      });
      res.end(body);
      return;
    }

    if (pathname === "/api/rooms") {
      if (method === "GET") {
        const fault = config.devFaults ? url.searchParams.get("fault") : null;
        if (fault === "500") throw new HttpError(500, "rooms service unavailable (injected)");
        if (fault === "slow") await new Promise((r) => setTimeout(r, 8000));
        return sendJson(res, 200, { rooms: rooms.list(), updatedAt: new Date().toISOString() });
      }
      if (method === "POST") {
        const spec = validateNewRoom(await readJsonBody(req), config.maxPlayers);
        try {
          const room = rooms.create(spec);
          log.info("room.created", { roomId: room.id, arena: room.arena });
          return sendJson(res, 201, { room: room.info() }, { location: `/api/rooms/${room.id}` });
        } catch (err) {
          if (err instanceof RoomError)
            throw new HttpError(err.code === "limit" ? 409 : 400, err.message);
          throw err;
        }
      }
      return sendJson(res, 405, { error: "GET or POST" }, { allow: "GET, POST" });
    }

    // Lab 7: server-side bots. POST adds `count` (they take free slots, 8 per room at most),
    // DELETE removes them all. Bots join the room's match; the room itself still empties (and the
    // match stops) when the last person leaves.
    const bots = pathname.match(/^\/api\/rooms\/([^/]+)\/bots$/);
    const botsRoomId = bots?.[1];
    if (botsRoomId !== undefined) {
      const room = rooms.get(decodeURIComponent(botsRoomId));
      if (!room) throw new HttpError(404, "no such room");
      if (method === "POST") {
        const body = BotsBody.safeParse(await readJsonBody(req));
        if (!body.success) throw new HttpError(400, "count: 1..8");
        const match = matchFor(room);
        let added = 0;
        while (added < body.data.count && match.addBot()) added += 1;
        log.info("bots.added", { roomId: room.id, added });
        room.emit("match-roster");
        return sendJson(res, 201, { room: room.id, added, bots: match.bots, players: match.size });
      }
      if (method === "DELETE") {
        const removed = room.match?.removeBots() ?? 0;
        return sendJson(res, 200, { room: room.id, removed });
      }
      return sendJson(res, 405, { error: "POST or DELETE" }, { allow: "POST, DELETE" });
    }

    if (pathname === "/api/stats" && method === "GET") {
      // Lab 5: one entry per running match — tick duration and timer jitter, bytes, inputs
      const matches = rooms.all().flatMap((room) => (room.match ? [room.match.stats()] : []));
      return sendJson(res, 200, { uptimeS: Math.round((Date.now() - started) / 1000), matches });
    }

    if (pathname === "/api/replays" && method === "GET") {
      return sendJson(res, 200, { replays: await listReplays(config.logDir) });
    }
    const replay = pathname.match(/^\/api\/replays\/([^/]+)$/);
    const replayId = replay?.[1];
    if (replayId && method === "GET") {
      const file = replayFile(config.logDir, decodeURIComponent(replayId));
      if (!file) throw new HttpError(400, "bad replay id");
      const mode = config.demoEndpoints ? url.searchParams.get("mode") : null;
      return sendReplay(res, file, mode);
    }

    if (pathname === "/api/slow" && config.demoEndpoints) {
      const ms = Math.min(5000, Number(url.searchParams.get("ms")) || 300);
      busyWait(ms);
      return sendJson(res, 200, { blockedMs: ms });
    }
    if (pathname.startsWith("/api/")) throw new HttpError(404, "no such endpoint");

    if (faults && pathname.startsWith("/__dev/")) {
      return faults(req, res, () => serveStatic(req, res, config.staticDir));
    }
    return serveStatic(req, res, config.staticDir);
  }

  return async function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      await route(req, res, url);
    } catch (err) {
      if (err instanceof HttpError) {
        if (!res.headersSent)
          sendJson(
            res,
            err.status,
            { error: err.message },
            err.status === 413 ? { connection: "close" } : {},
          );
        return;
      }
      log.error("http.error", { method: req.method, path: url.pathname, err });
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
      else res.destroy(err instanceof Error ? err : undefined);
    }
  };
}
