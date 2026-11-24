import { fetchJson } from "../assets/loader.js";

/**
 * The lobby's data layer: room list over HTTP, no DOM. Rendering is lobby-view.js, which only
 * listens to these events:
 *   "loading"            a refresh started
 *   "rooms"   detail: rooms[]           a refresh succeeded
 *   "error"   detail: Error             a refresh failed (timeout, HTTP error, bad JSON)
 *   "join"    detail: { room, name }    the player joined a room (the lobby has stopped itself)
 *
 * Every request has its own timeout (AbortSignal.timeout) and is cancelled the moment the player
 * leaves (stop()) or a newer refresh supersedes it — no orphaned requests, no late answers written
 * into a screen that is already gone.
 */
export class Lobby extends EventTarget {
  #url;
  #fetchJson;
  #intervalMs;
  #timeoutMs;
  #timer = null;
  #inflight = null;

  constructor({
    url = "/api/rooms",
    fetchJson: fetchImpl = fetchJson,
    intervalMs = 3000,
    timeoutMs = 2500,
  } = {}) {
    super();
    this.#url = url;
    this.#fetchJson = fetchImpl;
    this.#intervalMs = intervalMs;
    this.#timeoutMs = timeoutMs;
    this.rooms = [];
    this.lastUpdated = null;
    this.error = null;
  }

  get active() {
    return this.#timer !== null;
  }

  start() {
    if (this.#timer) return;
    this.#timer = setInterval(() => this.refresh(), this.#intervalMs);
    this.refresh();
  }

  /** The player left the lobby: stop polling and abort whatever is still in flight. */
  stop() {
    clearInterval(this.#timer);
    this.#timer = null;
    this.#inflight?.abort(new DOMException("left the lobby", "AbortError"));
    this.#inflight = null;
  }

  async refresh() {
    this.#inflight?.abort(new DOMException("superseded by a newer refresh", "AbortError"));
    const controller = new AbortController();
    this.#inflight = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.#timeoutMs)]);
    this.dispatchEvent(new Event("loading"));
    try {
      const data = await this.#fetchJson(this.#url, { signal });
      if (!Array.isArray(data?.rooms)) throw new TypeError("rooms: unexpected response shape");
      this.rooms = data.rooms;
      this.lastUpdated = Date.now();
      this.error = null;
      this.dispatchEvent(new CustomEvent("rooms", { detail: this.rooms }));
    } catch (err) {
      if (controller.signal.aborted) return; // we cancelled it ourselves: not an error to show
      this.error =
        err.name === "TimeoutError" ? new Error(`no answer in ${this.#timeoutMs} ms`) : err;
      this.dispatchEvent(new CustomEvent("error", { detail: this.error }));
    } finally {
      if (this.#inflight === controller) this.#inflight = null;
    }
  }

  join(roomId, name) {
    const room = this.rooms.find((r) => r.id === roomId);
    const player = String(name ?? "").trim();
    let problem = null;
    if (!room) problem = "pick a room first";
    else if (room.players >= room.maxPlayers) problem = `${room.name} is full`;
    else if (!player) problem = "enter a name";
    else if (player.length > 16) problem = "name: 16 characters at most";
    if (problem) {
      this.dispatchEvent(new CustomEvent("error", { detail: new Error(problem) }));
      return false;
    }
    this.stop();
    this.dispatchEvent(new CustomEvent("join", { detail: { room, name: player } }));
    return true;
  }
}
