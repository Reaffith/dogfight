import { EventEmitter } from "node:events";
import type { PlayerId } from "@dogfight/shared/ids.ts";
import type { PlayerRef, RoomInfo } from "@dogfight/shared/protocol/protocol.ts";
import { ARENAS as ARENA_DEFS, type ArenaId, isArenaId } from "@dogfight/shared/sim/arenas.ts";
import { type MatchLog, openMatchLog } from "./log/matchlog.ts";
import type { Logger } from "./logger.ts";
import type { Match } from "./match.ts";

export const ARENAS: readonly ArenaId[] = Object.freeze(Object.keys(ARENA_DEFS).filter(isArenaId));

export interface RoomSpec {
  readonly name: string;
  readonly arena?: ArenaId;
  readonly maxPlayers?: number;
}

/** Rooms that exist from start-up and are never deleted, even when empty. */
export const DEFAULT_ROOMS: readonly RoomSpec[] = Object.freeze([
  { name: "Classic #1", arena: "classic" },
  { name: "Asteroid Belt", arena: "belt", maxPlayers: 6 },
  { name: "Open Space", arena: "open" },
  { name: "Duel", arena: "classic", maxPlayers: 2 },
]);

export type RoomErrorCode = "full" | "not-found" | "limit" | "invalid";

export class RoomError extends Error {
  readonly code: RoomErrorCode;

  constructor(message: string, code: RoomErrorCode) {
    super(message);
    this.name = "RoomError";
    this.code = code;
  }
}

/** What a room needs to know about a player. The WebSocket layer's players carry more (the socket). */
export interface RoomPlayer {
  readonly id: PlayerId;
  readonly name: string;
}

export interface ChatLine {
  readonly from: PlayerRef;
  readonly text: string;
  readonly t: number;
}

/** One line of a match log: what happened, when, in which room. */
export type RoomLogEvent = Readonly<
  { t: number; room: string; type: string } & Record<string, unknown>
>;

/**
 * The events of a Room and their arguments, for Node's generic EventEmitter (Lab 6): `room.emit("leave",
 * player)` without a reason, or `room.on("chat", (p: RoomPlayer) => …)`, does not compile.
 */
export type RoomEvents<P extends RoomPlayer> = {
  join: [player: P];
  leave: [player: P, reason: string];
  chat: [message: ChatLine];
  empty: [];
  /** Every change, for the match log. */
  event: [event: RoomLogEvent];
  /** The match's roster changed: a player or a bot joined it (ws.ts, the bots endpoint). */
  "match-roster": [];
  error: [err: unknown];
};

export interface RoomOptions {
  id: string;
  name: string;
  arena?: ArenaId;
  maxPlayers?: number;
  permanent?: boolean;
}

/**
 * A room: a Map of players and events. Listeners run synchronously, in registration order, on emit.
 * Room never throws from emit: there is an "error" listener (see RoomManager), because an "error"
 * event without one would throw and take the whole process down.
 *
 * Generic over the player type: the room only uses `id` and `name`, the caller gets its own player
 * objects back (with their sockets) from `players`, "join" and "leave".
 */
export class Room<P extends RoomPlayer = RoomPlayer> extends EventEmitter<RoomEvents<P>> {
  readonly id: string;
  readonly name: string;
  readonly arena: ArenaId;
  readonly maxPlayers: number;
  readonly permanent: boolean;
  readonly players = new Map<PlayerId, P>();
  readonly createdAt = Date.now();
  /** The authoritative game while anyone is in the room (ws.ts creates and stops it). */
  match: Match | null = null;

  constructor({ id, name, arena = "classic", maxPlayers = 8, permanent = false }: RoomOptions) {
    super();
    this.id = id;
    this.name = name;
    this.arena = arena;
    this.maxPlayers = maxPlayers;
    this.permanent = permanent;
  }

  get size(): number {
    return this.players.size;
  }

  info(): RoomInfo {
    return {
      id: this.id,
      name: this.name,
      arena: this.arena,
      players: this.size,
      maxPlayers: this.maxPlayers,
    };
  }

  roster(): PlayerRef[] {
    return [...this.players.values()].map(({ id, name }) => ({ id, name }));
  }

  join(player: P): void {
    if (this.players.has(player.id)) return;
    if (this.size >= this.maxPlayers) throw new RoomError(`${this.name} is full`, "full");
    this.players.set(player.id, player);
    this.#record("join", { player: { id: player.id, name: player.name } });
    this.emit("join", player);
  }

  leave(playerId: PlayerId, reason = "left"): boolean {
    const player = this.players.get(playerId);
    if (!player) return false;
    this.players.delete(playerId);
    this.#record("leave", { player: { id: player.id, name: player.name }, reason });
    this.emit("leave", player, reason);
    if (this.size === 0) this.emit("empty");
    return true;
  }

  chat(playerId: PlayerId, text: string): ChatLine | null {
    const player = this.players.get(playerId);
    if (!player) return null;
    const message: ChatLine = { from: { id: player.id, name: player.name }, text, t: Date.now() };
    this.#record("chat", { from: message.from, text });
    this.emit("chat", message);
    return message;
  }

  /** A game event from the room's match (kill, pickup, …) goes into the same match log. */
  log(type: string, data: Readonly<Record<string, unknown>>): void {
    this.#record(type, data);
  }

  #record(type: string, data: Readonly<Record<string, unknown>>): void {
    this.emit("event", { t: Date.now(), room: this.id, type, ...data });
  }
}

export interface RoomManagerOptions {
  maxRooms?: number;
  maxPlayers?: number;
  logDir?: string | null;
  log?: Logger | undefined;
  idleMs?: number;
}

/**
 * Creates, finds and deletes rooms. A room that is not permanent is deleted when it becomes empty
 * (or if nobody joins it within `idleMs` of creation). Each "match" — from the first join until the
 * room is empty again — gets its own NDJSON log under `logDir` (null = no logs).
 */
export class RoomManager<P extends RoomPlayer = RoomPlayer> extends EventEmitter<{
  created: [room: Room<P>];
  deleted: [room: Room<P>];
}> {
  #rooms = new Map<string, Room<P>>();
  #logs = new Map<string, MatchLog>(); // room id -> open match log
  #seq = 0;
  readonly maxRooms: number;
  readonly maxPlayers: number;
  readonly logDir: string | null;
  readonly log: Logger | undefined;
  readonly idleMs: number;

  constructor({
    maxRooms = 20,
    maxPlayers = 8,
    logDir = null,
    log,
    idleMs = 60_000,
  }: RoomManagerOptions = {}) {
    super();
    this.maxRooms = maxRooms;
    this.maxPlayers = maxPlayers;
    this.logDir = logDir;
    this.log = log;
    this.idleMs = idleMs;
  }

  get size(): number {
    return this.#rooms.size;
  }

  get players(): number {
    let n = 0;
    for (const room of this.#rooms.values()) n += room.size;
    return n;
  }

  seed(rooms: readonly RoomSpec[] = DEFAULT_ROOMS): this {
    for (const r of rooms) this.create({ ...r, permanent: true });
    return this;
  }

  create({
    name,
    arena = "classic",
    maxPlayers = this.maxPlayers,
    permanent = false,
  }: RoomSpec & { permanent?: boolean; arena?: string }): Room<P> {
    if (this.#rooms.size >= this.maxRooms)
      throw new RoomError(`room limit (${this.maxRooms}) reached`, "limit");
    if (!isArenaId(arena)) throw new RoomError(`unknown arena "${arena}"`, "invalid");
    this.#seq += 1;
    const slug =
      String(name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 32) || "room";
    const room = new Room<P>({
      id: `${slug}-${this.#seq}`,
      name,
      arena,
      maxPlayers: Math.min(maxPlayers, this.maxPlayers),
      permanent,
    });
    room.on("error", (err) => this.log?.error("room.error", { roomId: room.id, err }));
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

  get(id: string): Room<P> | undefined {
    return this.#rooms.get(id);
  }

  all(): Room<P>[] {
    return [...this.#rooms.values()];
  }

  list(): RoomInfo[] {
    return this.all().map((r) => r.info());
  }

  delete(id: string): boolean {
    const room = this.#rooms.get(id);
    if (!room) return false;
    this.#rooms.delete(id);
    void this.#closeLog(room.id);
    this.emit("deleted", room);
    room.removeAllListeners();
    return true;
  }

  /** Flushes and closes every open match log (graceful shutdown). */
  async closeAll(): Promise<void> {
    await Promise.all([...this.#logs.keys()].map((id) => this.#closeLog(id)));
  }

  #logEvent(room: Room<P>, event: RoomLogEvent): void {
    if (!this.logDir) return;
    let matchLog = this.#logs.get(room.id);
    if (!matchLog) {
      matchLog = openMatchLog(room.id, this.logDir, { log: this.log });
      this.#logs.set(room.id, matchLog);
    }
    matchLog.write(event);
    if (event.type === "leave" && room.size === 0) void this.#closeLog(room.id); // the match is over
  }

  #closeLog(id: string): Promise<void> {
    const matchLog = this.#logs.get(id);
    if (!matchLog) return Promise.resolve();
    this.#logs.delete(id);
    return matchLog.close();
  }
}
