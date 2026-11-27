import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { pipeline } from "node:stream/promises";
import { devFaults } from "./dev-faults.js";
import { listReplays, replayFile } from "./log/replay.js";
import { ARENAS, RoomError } from "./rooms.js";
import { serveStatic } from "./static.js";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const BODY_LIMIT = 1024; // bytes: a room name and an arena, nothing more

function sendJson(res, status, body, headers = {}) {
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
export async function readJsonBody(req, limit = BODY_LIMIT) {
  if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
    throw new HttpError(415, "expected application/json");
  }
  if (Number(req.headers["content-length"]) > limit)
    throw new HttpError(413, `body over ${limit} bytes`);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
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

function validateNewRoom(body, maxPlayers) {
  if (body === null || typeof body !== "object" || Array.isArray(body))
    throw new HttpError(400, "expected an object");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
  if (name.length < 1 || name.length > 32 || /[\u0000-\u001f]/.test(name))
    throw new HttpError(400, "name: 1..32 characters");
  const arena = body.arena ?? "classic";
  if (!ARENAS.includes(arena)) throw new HttpError(400, `arena: one of ${ARENAS.join(", ")}`);
  const players = body.maxPlayers ?? maxPlayers;
  if (!Number.isInteger(players) || players < 2 || players > maxPlayers)
    throw new HttpError(400, `maxPlayers: 2..${maxPlayers}`);
  return { name, arena, maxPlayers: players };
}

/** Busy-waits on purpose (DEMO_ENDPOINTS only): shows what a blocking handler does to everyone else. */
function busyWait(ms) {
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
async function sendReplay(res, file, mode) {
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
    await new Promise((resolve, reject) => {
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
    if (err.code !== "ERR_STREAM_PREMATURE_CLOSE") throw err; // the client went away mid-download: fine
  }
}

export function createHttpHandler({ config, rooms, log, stats }) {
  const faults = config.devFaults ? devFaults(config.staticDir) : null;
  const loopDelay = monitorEventLoopDelay({ resolution: 10 });
  loopDelay.enable();
  const started = Date.now();

  function health(reset) {
    const mem = process.memoryUsage();
    // the histogram includes the 10 ms sampling resolution itself; report the delay beyond it
    const ms = (ns) => Math.max(0, Math.round((ns / 1e6 - 10) * 100) / 100);
    const body = {
      status: "ok",
      uptimeS: Math.round((Date.now() - started) / 1000),
      rooms: rooms.size,
      players: rooms.players,
      connections: stats.connections ?? 0,
      droppedMessages: stats.dropped ?? 0,
      memory: { rss: mem.rss, heapUsed: mem.heapUsed, external: mem.external },
      eventLoopDelayMs: {
        p50: ms(loopDelay.percentile(50)),
        p99: ms(loopDelay.percentile(99)),
        max: ms(loopDelay.max),
      },
    };
    if (reset) loopDelay.reset();
    return body;
  }

  async function route(req, res, url) {
    const { pathname } = url;
    const method = req.method;
    if (pathname === "/health") return sendJson(res, 200, health(url.searchParams.has("reset")));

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
          log.info("room created", { room: room.id });
          return sendJson(res, 201, { room: room.info() }, { location: `/api/rooms/${room.id}` });
        } catch (err) {
          if (err instanceof RoomError)
            throw new HttpError(err.code === "limit" ? 409 : 400, err.message);
          throw err;
        }
      }
      return sendJson(res, 405, { error: "GET or POST" }, { allow: "GET, POST" });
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
    if (replay && method === "GET") {
      const file = replayFile(config.logDir, decodeURIComponent(replay[1]));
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
    const url = new URL(req.url, "http://localhost");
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
      log.error("request failed", { method: req.method, url: req.url, err });
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
      else res.destroy(err);
    }
  };
}
