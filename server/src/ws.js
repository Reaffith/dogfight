import { randomUUID } from "node:crypto";
import { byteLength } from "@dogfight/shared/codec/index.js";
import { ARENAS } from "@dogfight/shared/sim/arenas.js";
import { WebSocket, WebSocketServer } from "ws";
import { Match } from "./match.js";
import { NetSim } from "./netsim.js";
import { CLOSE, encode, parseClientMessage } from "./protocol.js";
import { TokenBucket } from "./ratelimit.js";
import { RoomError } from "./rooms.js";

/**
 * The WebSocket side of the server: one state object per connection, the join handshake, message
 * validation, rate limiting, heartbeats, broadcasting room events, and the slow-client policy.
 *
 * Lab 5: each room runs a Match (match.js) while anyone is in it; inputs go to it, snapshots come
 * from it. Every message in and out of a socket passes through that socket's latency injector
 * (netsim.js), which is a no-op unless the client asked for lag, jitter or loss.
 *
 * Every socket gets an "error" listener: ws emits "error" for invalid frames, and an EventEmitter
 * that emits "error" with no listener throws — which, from inside a socket callback, kills the
 * process and every other player's connection with it (tools/crash-demo.js shows exactly that).
 */
export function attachWebSockets(server, { config, rooms, log, stats = {} }) {
  const wss = new WebSocketServer({ server, path: "/ws", maxPayload: config.maxPayload });
  const state = new WeakMap(); // socket -> { id, player, room, bucket, missedPongs, dropped }
  stats.connections = 0;
  stats.dropped = 0;

  /**
   * Sends one encoded message. Critical messages (welcome, roster) always go; non-critical ones
   * (chat now, snapshots in Lab 5) are skipped while the socket has more than SLOW_CLIENT_BYTES
   * queued — a client that can't keep up gets less, instead of the server buffering without limit.
   * Far beyond that (8×) the client is disconnected.
   */
  function sendTo(socket, data, { critical = false } = {}) {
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
  function deliver(socket, data, { critical = false, lossy = false } = {}) {
    const s = state.get(socket);
    if (!s) return false;
    return s.netsim.deliver("out", () => sendTo(socket, data, { critical }), { lossy });
  }

  function broadcast(room, data, options, except = null) {
    for (const player of room.players.values())
      if (player.socket !== except) deliver(player.socket, data, options);
  }

  function matchFor(room) {
    if (!room.match) {
      room.match = new Match({
        room,
        arena: ARENAS[room.arena] ?? ARENAS.classic,
        onEvent: (type, event) => room.log(type, event),
      });
      room.match.start();
      log.info("match started", { room: room.id, seed: room.match.seed });
    }
    return room.match;
  }

  function wireRoom(room) {
    room.match = null;
    const players = () =>
      broadcast(room, encode("players", { players: room.match?.roster() ?? [] }), {
        critical: true,
      });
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
    const roster = (change, except) =>
      broadcast(
        room,
        encode("roster", { players: room.roster(), change }),
        { critical: true },
        except,
      );
    // the player who joined gets "welcome" (with the same roster) instead of this broadcast
    room.on("join", (p) => roster({ kind: "join", player: { id: p.id, name: p.name } }, p.socket));
    room.on("leave", (p, reason) =>
      roster({ kind: "leave", player: { id: p.id, name: p.name }, reason }),
    );
    room.on("chat", (message) => broadcast(room, encode("chat", message)));
  }
  for (const room of rooms.all()) wireRoom(room);
  rooms.on("created", wireRoom);

  function reject(socket, code, reason) {
    log.info("closing socket", { id: state.get(socket)?.id, code, reason });
    socket.close(code, reason.slice(0, 120)); // a close reason must fit in 123 bytes
  }

  wss.on("connection", (socket, req) => {
    const query = new URL(req.url, "http://x").searchParams;
    const s = {
      id: randomUUID().slice(0, 8),
      player: null,
      room: null,
      bucket: new TokenBucket(config.msgRate, config.msgBurst),
      inputBucket: new TokenBucket(config.inputRate, config.inputBurst),
      codec: query.get("codec") === "json" ? "json" : "bin",
      netsim: new NetSim({
        lag: query.get("lag"),
        jitter: query.get("jitter"),
        drop: query.get("drop"),
      }),
      missedPongs: 0,
      dropped: 0,
      joinTimer: null,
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
      const parsed = parseClientMessage(data, isBinary);
      const bucket = parsed.ok && parsed.msg.type === "input" ? s.inputBucket : s.bucket;
      if (!bucket.take()) return reject(socket, CLOSE.RATE_LIMITED, "too many messages");
      if (!parsed.ok) return reject(socket, parsed.code, parsed.reason);
      const { msg } = parsed;
      const bytes = byteLength(isBinary ? data : data.toString());
      // the latency injector delays (or, for inputs, may drop) what the server sees
      s.netsim.deliver("in", () => handle(msg, bytes), { lossy: msg.type === "input" });
    });

    function handle(msg, bytes) {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (msg.type === "ping") {
        deliver(socket, encode("pong", { t: msg.t, tick: s.room?.match?.tick ?? 0 }), {
          critical: true,
        });
        return;
      }
      if (msg.type === "netsim") {
        const settings = s.netsim.set(msg);
        log.info("netsim", { id: s.id, ...settings });
        deliver(socket, encode("netsim", settings), { critical: true });
        return;
      }

      if (msg.type === "join") {
        if (s.room) return reject(socket, CLOSE.BAD_SHAPE, "already in a room");
        const room = rooms.get(msg.room);
        if (!room) return reject(socket, CLOSE.ROOM_UNAVAILABLE, "no such room");
        const player = { id: s.id, name: msg.name, socket };
        try {
          room.join(player);
        } catch (err) {
          if (err instanceof RoomError) return reject(socket, CLOSE.ROOM_UNAVAILABLE, err.message);
          throw err;
        }
        clearTimeout(s.joinTimer);
        s.player = player;
        s.room = room;
        // join() emitted "join" synchronously: everyone else already has the new roster
        deliver(
          socket,
          encode("welcome", { id: s.id, room: room.info(), players: room.roster() }),
          {
            critical: true,
          },
        );
        // ... and the game: the newcomer gets "match" (seed, tick, slots), everyone else "players"
        const match = matchFor(room);
        const welcome = match.addPlayer(player, {
          codec: s.codec,
          send: (data, options) => deliver(socket, data, options),
        });
        deliver(socket, encode("match", { ...welcome, codec: s.codec }), { critical: true });
        room.emit("match-join", player);
        return;
      }
      if (!s.room) return reject(socket, CLOSE.NOT_JOINED, "join first");
      if (msg.type === "input") s.room.match?.receiveInputs(s.player.id, msg, bytes);
      else if (msg.type === "chat") s.room.chat(s.player.id, msg.text);
      else if (msg.type === "leave") {
        s.room.leave(s.player.id, "left");
        s.room = null;
        s.player = null;
        armJoinTimer();
      }
    }

    socket.on("close", (code) => {
      clearTimeout(s.joinTimer);
      s.netsim.close();
      stats.connections -= 1;
      if (s.room)
        s.room.leave(s.player.id, code === CLOSE.GOING_AWAY ? "server shutdown" : "disconnected");
      log.info("socket closed", { id: s.id, code, dropped: s.dropped });
    });
  });

  // Heartbeat: a ping every HEARTBEAT_MS; a socket that missed two pongs in a row is dead (a laptop
  // lid closed, a NAT that forgot the mapping) and is terminated so its player leaves the room.
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      const s = state.get(socket);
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
    matches: () => rooms.all().flatMap((room) => (room.match ? [room.match] : [])),
    /** Graceful close: 1001 to everyone, wait up to `graceMs`, then terminate the stragglers. */
    async close(graceMs = 2000) {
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
