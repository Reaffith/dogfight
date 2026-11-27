import { Bus } from "@dogfight/shared/bus.ts";
import { RoomInfo } from "@dogfight/shared/protocol/protocol.ts";
import { z } from "zod";
import { errorName, fetchJson, HttpError, messageOf, postJson } from "../assets/loader.ts";

/** What the lobby announces; lobby-view.ts listens. */
export type LobbyEvents = {
  /** A refresh started. */
  loading: undefined;
  /** A refresh succeeded. */
  rooms: readonly RoomInfo[];
  /** A refresh failed (timeout, HTTP error, bad JSON) — or join/create was refused. */
  error: Error;
  /** The player joined a room (the lobby has stopped itself). */
  join: { readonly room: RoomInfo; readonly name: string };
  /** A room was created via POST /api/rooms. */
  created: RoomInfo;
};

/** GET /api/rooms and POST /api/rooms answers: parsed, like everything from the network (Lab 6). */
const RoomList = z.object({ rooms: z.array(RoomInfo) });
const Created = z.object({ room: RoomInfo });

type GetJson = (url: string, options: { signal?: AbortSignal }) => Promise<unknown>;
type PostJson = (url: string, body: unknown, options: { signal?: AbortSignal }) => Promise<unknown>;

export interface LobbyOptions {
  url?: string;
  fetchJson?: GetJson;
  postJson?: PostJson;
  intervalMs?: number;
  timeoutMs?: number;
}

/**
 * The lobby's data layer: room list over HTTP, no DOM. Rendering is lobby-view.ts, which only
 * listens to the events above (a typed Bus since Lab 6; it was an EventTarget with `detail: any`).
 *
 * Every request has its own timeout (AbortSignal.timeout) and is cancelled the moment the player
 * leaves (stop()) or a newer refresh supersedes it — no orphaned requests, no late answers written
 * into a screen that is already gone.
 */
export class Lobby extends Bus<LobbyEvents> {
  #url: string;
  #fetchJson: GetJson;
  #intervalMs: number;
  #timeoutMs: number;
  #timer: ReturnType<typeof setInterval> | null = null;
  #inflight: AbortController | null = null;
  #post: PostJson;
  rooms: readonly RoomInfo[] = [];
  lastUpdated: number | null = null;
  error: Error | null = null;

  constructor({
    url = "/api/rooms",
    fetchJson: fetchImpl = fetchJson,
    postJson: postImpl = postJson,
    intervalMs = 3000,
    timeoutMs = 2500,
  }: LobbyOptions = {}) {
    super();
    this.#post = postImpl;
    this.#url = url;
    this.#fetchJson = fetchImpl;
    this.#intervalMs = intervalMs;
    this.#timeoutMs = timeoutMs;
  }

  get active(): boolean {
    return this.#timer !== null;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.refresh(), this.#intervalMs);
    void this.refresh();
  }

  /** The player left the lobby: stop polling and abort whatever is still in flight. */
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#inflight?.abort(new DOMException("left the lobby", "AbortError"));
    this.#inflight = null;
  }

  async refresh(): Promise<void> {
    this.#inflight?.abort(new DOMException("superseded by a newer refresh", "AbortError"));
    const controller = new AbortController();
    this.#inflight = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.#timeoutMs)]);
    this.emit("loading", undefined);
    try {
      const data = RoomList.safeParse(await this.#fetchJson(this.#url, { signal }));
      if (!data.success) throw new TypeError("rooms: unexpected response shape");
      this.rooms = data.data.rooms;
      this.lastUpdated = Date.now();
      this.error = null;
      this.emit("rooms", this.rooms);
    } catch (err) {
      if (controller.signal.aborted) return; // we cancelled it ourselves: not an error to show
      this.error =
        errorName(err) === "TimeoutError"
          ? new Error(`no answer in ${this.#timeoutMs} ms`)
          : err instanceof Error
            ? err
            : new Error(String(err));
      this.emit("error", this.error);
    } finally {
      if (this.#inflight === controller) this.#inflight = null;
    }
  }

  /** POST /api/rooms; the server validates and may refuse (400, 409 room limit). */
  async createRoom({ name, arena }: { name: string; arena: string }): Promise<RoomInfo | null> {
    try {
      const answer = Created.safeParse(
        await this.#post(
          this.#url.split("?")[0] ?? this.#url,
          { name, arena },
          { signal: AbortSignal.timeout(this.#timeoutMs) },
        ),
      );
      if (!answer.success) throw new TypeError("unexpected response shape");
      const { room } = answer.data;
      this.emit("created", room);
      await this.refresh();
      return room;
    } catch (err) {
      const message =
        err instanceof HttpError && err.detail
          ? `create room: ${err.detail}`
          : `create room: ${messageOf(err)}`;
      this.emit("error", new Error(message));
      return null;
    }
  }

  join(roomId: string | null, name: unknown): boolean {
    const room = this.rooms.find((r) => r.id === roomId);
    const player = String(name ?? "").trim();
    let problem: string | null = null;
    if (!room) problem = "pick a room first";
    else if (room.players >= room.maxPlayers) problem = `${room.name} is full`;
    else if (!player) problem = "enter a name";
    else if (player.length > 16) problem = "name: 16 characters at most";
    if (problem || !room) {
      this.emit("error", new Error(problem ?? "pick a room first"));
      return false;
    }
    this.stop();
    this.emit("join", { room, name: player });
    return true;
  }
}
