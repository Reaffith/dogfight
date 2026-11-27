import { FATAL_CLOSE_CODES, PROTOCOL_VERSION } from "@dogfight/shared/protocol/protocol.js";

/**
 * A WebSocket that survives a flaky network.
 *
 *  - send() while not connected queues the message (up to `maxQueue`, oldest dropped first) and
 *    flushes it as soon as the socket opens.
 *  - An unexpected close reconnects after a growing, jittered delay ("equal jitter": half of
 *    min(maxMs, baseMs · 2^(n-1)) plus a random other half), so a restarting server isn't hit by
 *    every client at the same instant. A close code that means "the server rejected what we sent"
 *    (FATAL_CLOSE_CODES) does not reconnect — it would be rejected again.
 *  - Incoming messages are dispatched as events named after their type ("welcome", "roster",
 *    "chat", …), so listeners subscribe to what they need. Also: "open", "close", "status", "fatal".
 *    Binary frames (Lab 5 snapshots) arrive as a "binary" event with the ArrayBuffer.
 *  - sendRaw() sends an already-encoded frame (Lab 5 inputs) or drops it: an input that missed its
 *    moment is worthless, the next one carries it again.
 *  - bytesIn / bytesOut count what went over the socket, for the netgraph.
 *
 * The "open" event fires before the queue is flushed: a listener can send `join` first.
 */
export class Connection extends EventTarget {
  #url;
  #WebSocket;
  #socket = null;
  #queue = [];
  #attempt = 0;
  #timer = null;
  #stopped = true;
  #opts;

  constructor(
    url,
    {
      WebSocketImpl = globalThis.WebSocket,
      baseMs = 500,
      maxMs = 8000,
      maxQueue = 100,
      random = Math.random,
    } = {},
  ) {
    super();
    this.#url = url;
    this.#WebSocket = WebSocketImpl;
    this.#opts = { baseMs, maxMs, maxQueue, random };
    this.status = "idle";
    this.retryInMs = 0;
    this.bytesIn = 0;
    this.bytesOut = 0;
  }

  get queued() {
    return this.#queue.length;
  }

  connect() {
    this.#stopped = false;
    this.#open();
    return this;
  }

  /** Queues or sends `{ type, ...fields }` (the protocol version is added here). */
  send(message) {
    const data = JSON.stringify({ v: PROTOCOL_VERSION, ...message });
    if (this.#socket?.readyState === 1) {
      this.#socket.send(data);
      this.bytesOut += data.length;
      return true;
    }
    if (this.#queue.length >= this.#opts.maxQueue) this.#queue.shift();
    this.#queue.push(data);
    return false;
  }

  /** Sends an encoded frame (string or bytes) now, or drops it if the socket is not open. */
  sendRaw(data) {
    if (this.#socket?.readyState !== 1) return false;
    this.#socket.send(data);
    this.bytesOut += typeof data === "string" ? data.length : data.byteLength;
    return true;
  }

  /** The player left: no reconnects, nothing queued survives. */
  close(code = 1000, reason = "bye") {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#queue.length = 0;
    const socket = this.#socket;
    this.#socket = null;
    socket?.close(code, reason);
    this.#setStatus("closed");
  }

  #setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.dispatchEvent(new CustomEvent("status", { detail: status }));
  }

  #open() {
    this.#setStatus(this.#attempt ? "reconnecting" : "connecting");
    const socket = new this.#WebSocket(this.#url);
    socket.binaryType = "arraybuffer";
    this.#socket = socket;
    socket.onopen = () => {
      if (socket !== this.#socket) return;
      this.#attempt = 0;
      this.#setStatus("open");
      this.dispatchEvent(new Event("open"));
      while (this.#queue.length && socket.readyState === 1) {
        const data = this.#queue.shift();
        socket.send(data);
        this.bytesOut += data.length;
      }
    };
    socket.onmessage = (e) => {
      if (typeof e.data !== "string") {
        this.bytesIn += e.data.byteLength;
        this.dispatchEvent(new CustomEvent("binary", { detail: e.data }));
        return;
      }
      this.bytesIn += e.data.length;
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return; // not ours to crash on
      }
      if (msg && typeof msg.type === "string")
        this.dispatchEvent(new CustomEvent(msg.type, { detail: msg }));
    };
    socket.onerror = () => {
      // always followed by "close", which decides what to do
    };
    socket.onclose = (e) => {
      if (socket !== this.#socket) return; // an old socket we already replaced or closed
      this.#socket = null;
      this.dispatchEvent(new CustomEvent("close", { detail: { code: e.code, reason: e.reason } }));
      if (this.#stopped) return this.#setStatus("closed");
      if (FATAL_CLOSE_CODES.has(e.code)) {
        this.#stopped = true;
        this.#setStatus("closed");
        this.dispatchEvent(
          new CustomEvent("fatal", { detail: { code: e.code, reason: e.reason } }),
        );
        return;
      }
      this.#attempt += 1;
      const cap = Math.min(this.#opts.maxMs, this.#opts.baseMs * 2 ** (this.#attempt - 1));
      this.retryInMs = Math.round(cap / 2 + this.#opts.random() * (cap / 2));
      this.#setStatus("reconnecting");
      this.dispatchEvent(
        new CustomEvent("retry", { detail: { attempt: this.#attempt, delay: this.retryInMs } }),
      );
      this.#timer = setTimeout(() => this.#open(), this.retryInMs);
    };
  }
}
