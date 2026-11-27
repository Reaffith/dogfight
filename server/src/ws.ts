import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { byteLength } from "@dogfight/shared/codec/index.ts";
import { asPlayerId, assertNever, asTick, type PlayerId } from "@dogfight/shared/ids.ts";
import {
  CLOSE,
  type ClientMessage,
  type CloseCode,
  type CodecName,
  encodeMessage,
  type OutgoingServerMessage,
  parseClientMessage,
} from "@dogfight/shared/protocol/protocol.ts";
import { ARENAS } from "@dogfight/shared/sim/arenas.ts";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import type { ServerConfig } from "./config.ts";
import { startHeartbeat } from "./heartbeat.ts";
import type { Logger } from "./logger.ts";
import { Match } from "./match.ts";
import type { Metrics, RejectReason } from "./metrics.ts";
import { NetSim, settingFrom } from "./netsim.ts";
import { TokenBucket } from "./ratelimit.ts";
import { type Room, RoomError, type RoomManager, type RoomPlayer } from "./rooms.ts";

/** A player as the WebSocket layer knows them: the room's player plus their socket. */
export interface Player extends RoomPlayer {
  readonly socket: WebSocket;
}

export interface ServerStats {
  connections: number;
  dropped: number;
}

/** Where a connection is: not in a room yet, or in one — never "in a room without a player". */
type Seat = { readonly room: Room<Player>; readonly player: Player } | null;

interface Connection {
  readonly id: PlayerId;
  readonly ip: string;
  readonly bucket: TokenBucket;
  readonly inputBucket: TokenBucket;
  readonly codec: CodecName;
  readonly netsim: NetSim;
  seat: Seat;
  dropped: number;
  joinTimer: ReturnType<typeof setTimeout> | undefined;
}

interface SendOptions {
  readonly critical?: boolean;
  readonly lossy?: boolean;
}

const NO_TICK = asTick(0);

/** The reason label for /metrics when the server closes a socket with `code`. */
function reasonFor(code: CloseCode): RejectReason {
  switch (code) {
    case CLOSE.RATE_LIMITED:
      return "rate_limited";
    case CLOSE.NOT_JOINED:
      return "not_joined";
    case CLOSE.ROOM_UNAVAILABLE:
      return "room_unavailable";
    case CLOSE.JOIN_TIMEOUT:
      return "join_timeout";
    case CLOSE.TOO_BIG:
      return "too_big";
    case CLOSE.SLOW_CLIENT:
      return "slow_client";
    case CLOSE.GOING_AWAY:
      return "shutting_down";
    default:
      return "bad_message";
  }
}

/** "::ffff:1.2.3.4" (an IPv4 client on a dual-stack socket) is 1.2.3.4. */
function normalizeIp(ip: string): string {
  return ip.startsWith("::ffff:") ? ip.slice(7) : ip;
}

/**
 * The client's address. Behind a proxy (TRUST_PROXY=1) every connection comes from the proxy, so the
 * address is taken from the header the proxy sets: Fly-Client-IP, else the last X-Forwarded-For hop
 * (the one the proxy itself appended — the ones before it are whatever the client claimed).
 */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const fly = req.headers["fly-client-ip"];
    if (typeof fly === "string" && fly) return normalizeIp(fly.trim());
    const xff = req.headers["x-forwarded-for"];
    const last = (Array.isArray(xff) ? xff.join(",") : (xff ?? "")).split(",").at(-1)?.trim();
    if (last) return normalizeIp(last);
  }
  return normalizeIp(req.socket.remoteAddress ?? "unknown");
}

/**
 * Lab 8: is a handshake with this Origin allowed? CORS does not apply to WebSockets — any page on any
 * site can open one to us and the browser will send the visitor's cookies along — so the server
 * checks the Origin header itself. Allowed: the page's own origin (the Origin's host is the Host the
 * request was sent to — this server, or the proxy in front of it), anything in ALLOWED_ORIGINS, and
 * no Origin at all: browsers always send one on a WebSocket handshake, so a request without it is a
 * script or a bot, which could fake any Origin anyway and is held back by the per-IP limits instead.
 */
export function originAllowed(
  origin: string | undefined,
  host: string | undefined,
  allowed: readonly string[],
): boolean {
  if (origin === undefined) return true;
  if (allowed.includes("*") || allowed.includes(origin)) return true;
  try {
    return host !== undefined && new URL(origin).host === host;
  } catch {
    return false; // "null" (a sandboxed iframe, a file:// page) and garbage
  }
}

/** Refuses a WebSocket upgrade with a plain HTTP response (the handshake never completes). */
function refuseUpgrade(socket: Duplex, status: number, text: string): void {
  socket.end(
    `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
  );
}

/** ws hands over a Buffer, an ArrayBuffer or (fragmented) Buffer[]: one Buffer, always. */
function toBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

/**
 * The WebSocket side of the server: one state object per connection, the join handshake, message
 * validation, rate limiting, heartbeats, broadcasting room events, and the slow-client policy.
 *
 * Lab 5: each room runs a Match (match.ts) while anyone is in it; inputs go to it, snapshots come
 * from it. Every message in and out of a socket passes through that socket's latency injector
 * (netsim.ts), which is a no-op unless the client asked for lag, jitter or loss.
 *
 * Lab 6: every frame goes through parseClientMessage (shared/protocol) — `unknown` in, a typed
 * ClientMessage or a close code out — and `handle` switches over the union with a `never` default.
 *
 * Every socket gets an "error" listener: ws emits "error" for invalid frames, and an EventEmitter
 * that emits "error" with no listener throws — which, from inside a socket callback, kills the
 * process and every other player's connection with it (tools/crash-demo.js shows exactly that).
 */
export function attachWebSockets(
  server: Server,
  {
    config,
    rooms,
    log,
    stats,
    metrics,
  }: {
    config: ServerConfig;
    rooms: RoomManager<Player>;
    log: Logger;
    stats: ServerStats;
    metrics: Metrics;
  },
) {
  // noServer: the upgrade is ours to accept or refuse (origin, per-IP limits) before ws sees it
  const wss = new WebSocketServer({ noServer: true, maxPayload: config.maxPayload });
  const state = new WeakMap<WebSocket, Connection>();
  stats.connections = 0;
  stats.dropped = 0;
  /** Open connections and recent handshakes per client IP (Lab 8). */
  const perIp = new Map<string, number>();
  const handshakes = new Map<string, TokenBucket>();
  let accepting = true;

  function refuse(
    socket: Duplex,
    reason: RejectReason,
    status: number,
    fields: Record<string, unknown>,
  ): void {
    metrics.rejected(reason);
    log.warn("ws.rejected", { reason, status, ...fields });
    refuseUpgrade(socket, status, reason);
  }

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy()); // a reset during the handshake is not a crash
    const ip = clientIp(req, config.trustProxy);
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path !== "/ws") return refuse(socket, "bad_path", 404, { ip, path });
    if (!accepting) return refuse(socket, "shutting_down", 503, { ip });
    const origin = req.headers.origin;
    if (!originAllowed(origin, req.headers.host, config.allowedOrigins))
      return refuse(socket, "origin", 403, { ip, origin });
    let bucket = handshakes.get(ip);
    if (!bucket) {
      bucket = new TokenBucket(config.handshakeRate, config.handshakeBurst);
      handshakes.set(ip, bucket);
    }
    if (!bucket.take()) return refuse(socket, "handshake_rate", 429, { ip });
    if ((perIp.get(ip) ?? 0) >= config.maxConnectionsPerIp)
      return refuse(socket, "ip_limit", 429, { ip, open: perIp.get(ip) });
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });
  // forget the buckets of IPs that have been quiet for a while (they are full again anyway)
  const sweep = setInterval(() => {
    for (const [ip, bucket] of handshakes) if (bucket.full) handshakes.delete(ip);
  }, 60_000);
  sweep.unref();

  /**
   * Sends one encoded message. Critical messages (welcome, roster) always go; non-critical ones
   * (chat, snapshots) are skipped while the socket has more than SLOW_CLIENT_BYTES queued — a
   * client that can't keep up gets less, instead of the server buffering without limit.
   * Far beyond that (8×) the client is disconnected.
   */
  function sendTo(
    socket: WebSocket,
    data: string | Uint8Array,
    { critical = false } = {},
  ): boolean {
    if (socket.readyState !== WebSocket.OPEN) return false;
    const queued = socket.bufferedAmount;
    if (queued > config.slowClientBytes * 8) {
      const s = state.get(socket);
      metrics.rejected("slow_client");
      log.warn("ws.slow_client", { playerId: s?.id, roomId: s?.seat?.room.id, queued });
      socket.close(CLOSE.SLOW_CLIENT, "too slow");
      return false;
    }
    if (!critical && queued > config.slowClientBytes) {
      const s = state.get(socket);
      if (s) s.dropped += 1;
      stats.dropped += 1;
      metrics.dropped();
      return false;
    }
    socket.send(data);
    metrics.sent(data);
    return true;
  }

  /** sendTo, through the socket's latency injector. `lossy` messages may be dropped by it. */
  function deliver(
    socket: WebSocket,
    data: string | Uint8Array,
    options: SendOptions = {},
  ): boolean {
    const s = state.get(socket);
    if (!s) return false;
    const { critical = false, lossy = false } = options;
    return s.netsim.deliver("out", () => sendTo(socket, data, { critical }), { lossy });
  }

  /** A JSON control message to one socket. */
  function message(socket: WebSocket, msg: OutgoingServerMessage, options?: SendOptions): boolean {
    return deliver(socket, encodeMessage(msg), options);
  }

  function broadcast(
    room: Room<Player>,
    msg: OutgoingServerMessage,
    options: SendOptions = {},
    except: WebSocket | null = null,
  ): void {
    const data = encodeMessage(msg);
    for (const player of room.players.values())
      if (player.socket !== except) deliver(player.socket, data, options);
  }

  function matchFor(room: Room<Player>): Match {
    if (!room.match) {
      const match = new Match({
        room,
        arena: ARENAS[room.arena],
        onEvent: (type, event) => room.log(type, event),
        onTick: (ms) => metrics.tick(ms),
      });
      match.start();
      room.match = match;
      log.info("match.started", { roomId: room.id, seed: match.seed });
    }
    return room.match;
  }

  function wireRoom(room: Room<Player>): void {
    room.match = null;
    const players = () =>
      broadcast(room, { type: "players", players: room.match?.roster() ?? [] }, { critical: true });
    room.on("leave", (p) => {
      if (room.match?.removePlayer(p.id)) players();
    });
    room.on("empty", () => {
      if (!room.match) return;
      log.info("match.over", { roomId: room.id, ticks: room.match.tick });
      room.match.stop();
      room.match = null;
    });
    room.on("match-roster", players);
    // the player who joined gets "welcome" (with the same roster) instead of this broadcast
    room.on("join", (p) =>
      broadcast(
        room,
        {
          type: "roster",
          players: room.roster(),
          change: { kind: "join", player: { id: p.id, name: p.name } },
        },
        { critical: true },
        p.socket,
      ),
    );
    room.on("leave", (p, reason) =>
      broadcast(
        room,
        {
          type: "roster",
          players: room.roster(),
          change: { kind: "leave", player: { id: p.id, name: p.name }, reason },
        },
        { critical: true },
      ),
    );
    room.on("chat", (line) => broadcast(room, { type: "chat", ...line }));
  }
  for (const room of rooms.all()) wireRoom(room);
  rooms.on("created", wireRoom);

  function reject(socket: WebSocket, code: CloseCode, reason: string): void {
    if (socket.readyState !== WebSocket.OPEN) return; // already closing: one rejection per socket
    const s = state.get(socket);
    metrics.rejected(reasonFor(code));
    log.info("ws.closing", { playerId: s?.id, roomId: s?.seat?.room.id, code, reason });
    socket.close(code, reason.slice(0, 120)); // a close reason must fit in 123 bytes
  }

  wss.on("connection", (socket, req) => {
    const query = new URL(req.url ?? "/", "http://x").searchParams;
    const ip = clientIp(req, config.trustProxy);
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    const s: Connection = {
      id: asPlayerId(randomUUID().slice(0, 8)),
      ip,
      seat: null,
      bucket: new TokenBucket(config.msgRate, config.msgBurst),
      inputBucket: new TokenBucket(config.inputRate, config.inputBurst),
      codec: query.get("codec") === "json" ? "json" : "bin",
      netsim: new NetSim({
        lag: settingFrom(query.get("lag")),
        jitter: settingFrom(query.get("jitter")),
        drop: settingFrom(query.get("drop")),
      }),
      dropped: 0,
      joinTimer: undefined,
    };
    state.set(socket, s);
    stats.connections += 1;
    log.info("ws.open", { playerId: s.id, ip });
    const armJoinTimer = () => {
      s.joinTimer = setTimeout(
        () => reject(socket, CLOSE.JOIN_TIMEOUT, "join timeout"),
        config.joinTimeoutMs,
      );
    };
    armJoinTimer();

    socket.on("error", (err) => log.warn("ws.error", { playerId: s.id, err }));
    socket.on("pong", () => heartbeat.pong(socket));

    socket.on("message", (data, isBinary) => {
      // frames that were already on the wire when we closed the socket are not worth parsing
      if (socket.readyState !== WebSocket.OPEN) return;
      const buffer = toBuffer(data);
      const parsed = parseClientMessage(isBinary ? buffer : buffer.toString("utf8"));
      metrics.received(parsed.ok ? parsed.msg.type : "invalid", buffer.byteLength);
      const bucket = parsed.ok && parsed.msg.type === "input" ? s.inputBucket : s.bucket;
      if (!bucket.take()) {
        reject(socket, CLOSE.RATE_LIMITED, "too many messages");
        return;
      }
      if (!parsed.ok) {
        reject(socket, parsed.code, parsed.reason);
        return;
      }
      const { msg } = parsed;
      const bytes = isBinary ? buffer.byteLength : byteLength(buffer.toString("utf8"));
      // the latency injector delays (or, for inputs, may drop) what the server sees
      s.netsim.deliver("in", () => handle(msg, bytes), { lossy: msg.type === "input" });
    });

    function join(room: Room<Player>, name: string): void {
      const player: Player = { id: s.id, name, socket };
      try {
        room.join(player);
      } catch (err) {
        if (err instanceof RoomError) {
          reject(socket, CLOSE.ROOM_UNAVAILABLE, err.message);
          return;
        }
        throw err;
      }
      clearTimeout(s.joinTimer);
      s.seat = { room, player };
      log.info("player.joined", { roomId: room.id, playerId: s.id });
      // join() emitted "join" synchronously: everyone else already has the new roster
      message(
        socket,
        { type: "welcome", id: s.id, room: room.info(), players: room.roster() },
        { critical: true },
      );
      // ... and the game: the newcomer gets "match" (seed, tick, slots), everyone else "players"
      const match = matchFor(room);
      const welcome = match.addPlayer(player, {
        codec: s.codec,
        send: (frame, options) => deliver(socket, frame, options),
      });
      message(socket, { ...welcome, codec: s.codec }, { critical: true });
      room.emit("match-roster");
    }

    function handle(msg: ClientMessage, bytes: number): void {
      if (socket.readyState !== WebSocket.OPEN) return;
      const seat = s.seat;
      switch (msg.type) {
        case "ping":
          message(
            socket,
            { type: "pong", t: msg.t, tick: seat?.room.match?.tick ?? NO_TICK },
            {
              critical: true,
            },
          );
          return;
        case "netsim": {
          const settings = s.netsim.set(msg);
          log.info("netsim.set", { playerId: s.id, ...settings });
          message(socket, { type: "netsim", ...settings }, { critical: true });
          return;
        }
        case "join": {
          if (seat) {
            reject(socket, CLOSE.BAD_SHAPE, "already in a room");
            return;
          }
          const room = rooms.get(msg.room);
          if (!room) {
            reject(socket, CLOSE.ROOM_UNAVAILABLE, "no such room");
            return;
          }
          join(room, msg.name);
          return;
        }
        case "input":
          if (!seat) {
            reject(socket, CLOSE.NOT_JOINED, "join first");
            return;
          }
          seat.room.match?.receiveInputs(seat.player.id, msg, bytes);
          return;
        case "chat":
          if (!seat) {
            reject(socket, CLOSE.NOT_JOINED, "join first");
            return;
          }
          seat.room.chat(seat.player.id, msg.text);
          return;
        case "leave":
          if (!seat) {
            reject(socket, CLOSE.NOT_JOINED, "join first");
            return;
          }
          seat.room.leave(seat.player.id, "left");
          s.seat = null;
          armJoinTimer();
          return;
        default:
          assertNever(msg, "client message");
      }
    }

    socket.on("close", (code) => {
      clearTimeout(s.joinTimer);
      s.netsim.close();
      stats.connections -= 1;
      const open = (perIp.get(ip) ?? 1) - 1;
      if (open > 0) perIp.set(ip, open);
      else perIp.delete(ip);
      s.seat?.room.leave(
        s.seat.player.id,
        code === CLOSE.GOING_AWAY ? "server shutdown" : "disconnected",
      );
      log.info("ws.closed", { playerId: s.id, roomId: s.seat?.room.id, code, dropped: s.dropped });
    });
  });

  const heartbeat = startHeartbeat(() => wss.clients, {
    intervalMs: config.heartbeatMs,
    onDead: (socket) => log.info("ws.heartbeat_lost", { playerId: state.get(socket)?.id }),
  });

  return {
    wss,
    sendTo,
    matchFor,
    matches: (): Match[] => rooms.all().flatMap((room) => (room.match ? [room.match] : [])),
    /** Connections per client IP right now (for tests). */
    connectionsFrom: (ip: string): number => perIp.get(ip) ?? 0,
    /**
     * Graceful close: no new handshakes; every client gets a "shutdown" message and then a close
     * frame with 1001 (going away); after `graceMs` the stragglers are terminated.
     */
    async close(graceMs = config.shutdownGraceMs): Promise<void> {
      accepting = false;
      clearInterval(sweep);
      heartbeat.stop();
      for (const room of rooms.all()) room.match?.stop();
      const bye = encodeMessage({
        type: "shutdown",
        reason: "the server is restarting",
        retryInMs: 5000,
      });
      for (const socket of wss.clients) {
        sendTo(socket, bye, { critical: true }); // straight to the socket: no latency injector now
        socket.close(CLOSE.GOING_AWAY, "server shutting down");
      }
      const deadline = Date.now() + graceMs;
      while (wss.clients.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      for (const socket of wss.clients) socket.terminate();
      await new Promise((r) => wss.close(r));
    },
  };
}

export type WebSocketLayer = ReturnType<typeof attachWebSockets>;
