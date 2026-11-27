import { EventEmitter } from "node:events";
import { ARENAS as ARENA_DEFS } from "@dogfight/shared/sim/arenas.js";
import { openMatchLog } from "./log/matchlog.js";

export const ARENAS = Object.freeze(Object.keys(ARENA_DEFS));

/** Rooms that exist from start-up and are never deleted, even when empty. */
export const DEFAULT_ROOMS = Object.freeze([
  { name: "Classic #1", arena: "classic" },
  { name: "Asteroid Belt", arena: "belt", maxPlayers: 6 },
  { name: "Open Space", arena: "open" },
  { name: "Duel", arena: "classic", maxPlayers: 2 },
]);

export class RoomError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "RoomError";
    this.code = code; // "full" | "not-found" | "limit" | "invalid"
  }
}

/**
 * A room: a Map of players and events. Listeners run synchronously, in registration order, on emit.
 *   "join"  (player)            "leave" (player, reason)     "chat" ({ from, text, t })
 *   "empty" ()                  "event" ({ t, room, type, … }) — every change, for the match log
 * Room never throws from emit: there is an "error" listener (see RoomManager), because an "error"
 * event without one would throw and take the whole process down.
 */
export class Room extends EventEmitter {
  constructor({ id, name, arena = "classic", maxPlayers = 8, permanent = false }) {
    super();
    this.id = id;
    this.name = name;
    this.arena = arena;
    this.maxPlayers = maxPlayers;
    this.permanent = permanent;
    this.players = new Map();
    this.createdAt = Date.now();
  }

  get size() {
    return this.players.size;
  }

  info() {
    return {
      id: this.id,
      name: this.name,
      arena: this.arena,
      players: this.size,
      maxPlayers: this.maxPlayers,
    };
  }

  roster() {
    return [...this.players.values()].map(({ id, name }) => ({ id, name }));
  }

  join(player) {
    if (this.players.has(player.id)) return;
    if (this.size >= this.maxPlayers) throw new RoomError(`${this.name} is full`, "full");
    this.players.set(player.id, player);
    this.#record("join", { player: { id: player.id, name: player.name } });
    this.emit("join", player);
  }

  leave(playerId, reason = "left") {
    const player = this.players.get(playerId);
    if (!player) return false;
    this.players.delete(playerId);
    this.#record("leave", { player: { id: player.id, name: player.name }, reason });
    this.emit("leave", player, reason);
    if (this.size === 0) this.emit("empty");
    return true;
  }

  chat(playerId, text) {
    const player = this.players.get(playerId);
    if (!player) return null;
    const message = { from: { id: player.id, name: player.name }, text, t: Date.now() };
    this.#record("chat", { from: message.from, text });
    this.emit("chat", message);
    return message;
  }

  /** A game event from the room's match (kill, pickup, …) goes into the same match log. */
  log(type, data) {
    this.#record(type, data);
  }

  #record(type, data) {
    this.emit("event", { t: Date.now(), room: this.id, type, ...data });
  }
}

/**
 * Creates, finds and deletes rooms. A room that is not permanent is deleted when it becomes empty
 * (or if nobody joins it within `idleMs` of creation). Each "match" — from the first join until the
 * room is empty again — gets its own NDJSON log under `logDir` (null = no logs).
 */
export class RoomManager extends EventEmitter {
  #rooms = new Map();
  #logs = new Map(); // room id -> open match log
  #seq = 0;

  constructor({ maxRooms = 20, maxPlayers = 8, logDir = null, log, idleMs = 60_000 } = {}) {
    super();
    this.maxRooms = maxRooms;
    this.maxPlayers = maxPlayers;
    this.logDir = logDir;
    this.log = log;
    this.idleMs = idleMs;
  }

  get size() {
    return this.#rooms.size;
  }

  get players() {
    let n = 0;
    for (const room of this.#rooms.values()) n += room.size;
    return n;
  }

  seed(rooms = DEFAULT_ROOMS) {
    for (const r of rooms) this.create({ ...r, permanent: true });
    return this;
  }

  create({ name, arena = "classic", maxPlayers = this.maxPlayers, permanent = false }) {
    if (this.#rooms.size >= this.maxRooms)
      throw new RoomError(`room limit (${this.maxRooms}) reached`, "limit");
    if (!ARENAS.includes(arena)) throw new RoomError(`unknown arena "${arena}"`, "invalid");
    this.#seq += 1;
    const slug =
      String(name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 32) || "room";
    const room = new Room({
      id: `${slug}-${this.#seq}`,
      name,
      arena,
      maxPlayers: Math.min(maxPlayers, this.maxPlayers),
      permanent,
    });
    room.on("error", (err) => this.log?.error("room error", { room: room.id, err }));
    room.on("event", (event) => this.#logEvent(room, event));
    room.on("empty", () => {
      if (!room.permanent) this.delete(room.id);
    });
    if (!permanent) {
      const idle = setTimeout(() => {
        if (room.size === 0 && this.#rooms.get(room.id) === room) this.delete(room.id);
      }, this.idleMs);
      idle.unref();
    }
    this.#rooms.set(room.id, room);
    this.emit("created", room);
    return room;
  }

  get(id) {
    return this.#rooms.get(id);
  }

  all() {
    return [...this.#rooms.values()];
  }

  list() {
    return this.all().map((r) => r.info());
  }

  delete(id) {
    const room = this.#rooms.get(id);
    if (!room) return false;
    this.#rooms.delete(id);
    this.#closeLog(room.id);
    this.emit("deleted", room);
    room.removeAllListeners();
    return true;
  }

  /** Flushes and closes every open match log (graceful shutdown). */
  async closeAll() {
    await Promise.all([...this.#logs.keys()].map((id) => this.#closeLog(id)));
  }

  #logEvent(room, event) {
    if (!this.logDir) return;
    let matchLog = this.#logs.get(room.id);
    if (!matchLog) {
      matchLog = openMatchLog(room.id, this.logDir, { log: this.log });
      this.#logs.set(room.id, matchLog);
    }
    matchLog.write(event);
    if (event.type === "leave" && room.size === 0) this.#closeLog(room.id); // the match is over
  }

  #closeLog(id) {
    const matchLog = this.#logs.get(id);
    if (!matchLog) return Promise.resolve();
    this.#logs.delete(id);
    return matchLog.close();
  }
}
