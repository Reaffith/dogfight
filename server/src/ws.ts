import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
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
import type { Logger } from "./logger.ts";
import { Match } from "./match.ts";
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
  readonly bucket: TokenBucket;
  readonly inputBucket: TokenBucket;
  readonly codec: CodecName;
  readonly netsim: NetSim;
  seat: Seat;
  missedPongs: number;
  dropped: number;
  joinTimer: ReturnType<typeof setTimeout> | undefined;
}

interface SendOptions {
  readonly critical?: boolean;
  readonly lossy?: boolean;
}

const NO_TICK = asTick(0);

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
  }: { config: ServerConfig; rooms: RoomManager<Player>; log: Logger; stats: ServerStats },
) {
  const wss = new WebSocketServer({ server, path: "/ws", maxPayload: config.maxPayload });
  const state = new WeakMap<WebSocket, Connection>();
  stats.connections = 0;
  stats.dropped = 0;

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
      log.warn("slow client disconnected", { id: state.get(socket)?.id, queued });
      socket.close(CLOSE.SLOW_CLIENT, "too slow");
      return false;
    }
    if (!critical && queued > config.slowClientBytes) {
      const s = state.get(socket);
      if (s) s.dropped += 1;
      stats.dropped += 1;
      return false;
    }
    socket.send(data);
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
      });
      match.start();
      room.match = match;
      log.info("match started", { room: room.id, seed: match.seed });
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
      log.info("match over", { room: room.id, ticks: room.match.tick });
      room.match.stop();
      room.match = null;
    });
    room.on("match-join", players);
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
    log.info("closing socket", { id: state.get(socket)?.id, code, reason });
    socket.close(code, reason.slice(0, 120)); // a close reason must fit in 123 bytes
  }

  wss.on("connection", (socket, req) => {
    const query = new URL(req.url ?? "/", "http://x").searchParams;
    const s: Connection = {
      id: asPlayerId(randomUUID().slice(0, 8)),
      seat: null,
      bucket: new TokenBucket(config.msgRate, config.msgBurst),
      inputBucket: new TokenBucket(config.inputRate, config.inputBurst),
      codec: query.get("codec") === "json" ? "json" : "bin",
      netsim: new NetSim({
        lag: settingFrom(query.get("lag")),
        jitter: settingFrom(query.get("jitter")),
        drop: settingFrom(query.get("drop")),
      }),
      missedPongs: 0,
      dropped: 0,
      joinTimer: undefined,
    };
    state.set(socket, s);
    stats.connections += 1;
    log.info("socket open", { id: s.id, ip: req.socket.remoteAddress });
    const armJoinTimer = () => {
      s.joinTimer = setTimeout(
        () => reject(socket, CLOSE.JOIN_TIMEOUT, "join timeout"),
        config.joinTimeoutMs,
      );
    };
    armJoinTimer();

    socket.on("error", (err) => log.warn("socket error", { id: s.id, err }));
    socket.on("pong", () => {
      s.missedPongs = 0;
    });

    socket.on("message", (data, isBinary) => {
      const buffer = toBuffer(data);
      const parsed = parseClientMessage(isBinary ? buffer : buffer.toString("utf8"));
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
      room.emit("match-join", player);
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
          log.info("netsim", { id: s.id, ...settings });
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
      s.seat?.room.leave(
        s.seat.player.id,
        code === CLOSE.GOING_AWAY ? "server shutdown" : "disconnected",
      );
      log.info("socket closed", { id: s.id, code, dropped: s.dropped });
    });
  });

  // Heartbeat: a ping every HEARTBEAT_MS; a socket that missed two pongs in a row is dead (a laptop
  // lid closed, a NAT that forgot the mapping) and is terminated so its player leaves the room.
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      const s = state.get(socket);
      if (!s) continue;
      if (s.missedPongs >= 2) {
        log.info("heartbeat lost", { id: s.id });
        socket.terminate();
        continue;
      }
      s.missedPongs += 1;
      socket.ping();
    }
  }, config.heartbeatMs);

  return {
    wss,
    sendTo,
    matches: (): Match[] => rooms.all().flatMap((room) => (room.match ? [room.match] : [])),
    /** Graceful close: 1001 to everyone, wait up to `graceMs`, then terminate the stragglers. */
    async close(graceMs = 2000): Promise<void> {
      clearInterval(heartbeat);
      for (const room of rooms.all()) room.match?.stop();
      for (const socket of wss.clients) socket.close(CLOSE.GOING_AWAY, "server shutting down");
      const deadline = Date.now() + graceMs;
      while (wss.clients.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      for (const socket of wss.clients) socket.terminate();
      await new Promise((r) => wss.close(r));
    },
  };
}

export type WebSocketLayer = ReturnType<typeof attachWebSockets>;
