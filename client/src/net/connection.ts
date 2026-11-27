import { Bus } from "@dogfight/shared/bus.ts";
import {
  encodeMessage,
  FATAL_CLOSE_CODES,
  type OutgoingClientMessage,
  parseServerMessage,
  type ServerMessage,
} from "@dogfight/shared/protocol/protocol.ts";

export type ConnectionStatus = "idle" | "connecting" | "open" | "reconnecting" | "closed";

export interface CloseInfo {
  readonly code: number;
  readonly reason: string;
}

/**
 * The connection's events: one per server message type — `{ [M in ServerMessage as M["type"]]: M }`
 * maps the union of messages to a table keyed by their `type`, so `on("match", (m) => m.seed)` knows
 * `m` is the "match" message — plus the connection's own lifecycle events.
 */
export type ConnectionEvents = { [M in ServerMessage as M["type"]]: M } & {
  open: undefined;
  close: CloseInfo;
  status: ConnectionStatus;
  fatal: CloseInfo;
  retry: { readonly attempt: number; readonly delay: number };
  /** A binary frame (Lab 5 snapshots). */
  binary: ArrayBuffer;
  /** A text frame that is not a valid message: ignored, but counted and announced. */
  invalid: { readonly reason: string };
};

/** What the connection needs from a WebSocket: the browser's, or a test double. */
export interface SocketLike {
  binaryType: BinaryType;
  readonly readyState: number;
  onopen: ((ev: Event) => unknown) | null;
  onmessage: ((ev: MessageEvent) => unknown) | null;
  onerror: ((ev: Event) => unknown) | null;
  onclose: ((ev: CloseEvent) => unknown) | null;
  send(data: string | ArrayBufferView<ArrayBuffer>): void;
  close(code?: number, reason?: string): void;
}
export type SocketFactory = new (url: string) => SocketLike;

export interface ConnectionOptions {
  WebSocketImpl?: SocketFactory;
  baseMs?: number;
  maxMs?: number;
  maxQueue?: number;
  random?: () => number;
}

const OPEN = 1;

/**
 * A WebSocket that survives a flaky network.
 *
 *  - send() while not connected queues the message (up to `maxQueue`, oldest dropped first) and
 *    flushes it as soon as the socket opens.
 *  - An unexpected close reconnects after a growing, jittered delay ("equal jitter": half of
 *    min(maxMs, baseMs · 2^(n-1)) plus a random other half), so a restarting server isn't hit by
 *    every client at the same instant. A close code that means "the server rejected what we sent"
 *    (FATAL_CLOSE_CODES) does not reconnect — it would be rejected again.
 *  - Incoming JSON is parsed by the shared schema (parseServerMessage, Lab 6) and emitted as an event
 *    named after its type, typed by ConnectionEvents. A message that fails the schema is dropped.
 *  - sendRaw() sends an already-encoded frame (Lab 5 inputs) or drops it: an input that missed its
 *    moment is worthless, the next one carries it again.
 *  - bytesIn / bytesOut count what went over the socket, for the netgraph.
 *
 * The "open" event fires before the queue is flushed: a listener can send `join` first.
 */
export class Connection extends Bus<ConnectionEvents> {
  #url: string;
  #WebSocket: SocketFactory;
  #socket: SocketLike | null = null;
  #queue: string[] = [];
  #attempt = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #stopped = true;
  #opts: Required<Omit<ConnectionOptions, "WebSocketImpl">>;
  status: ConnectionStatus = "idle";
  retryInMs = 0;
  bytesIn = 0;
  bytesOut = 0;
  invalidMessages = 0;

  constructor(
    url: string,
    {
      WebSocketImpl = WebSocket,
      baseMs = 500,
      maxMs = 8000,
      maxQueue = 100,
      random = Math.random,
    }: ConnectionOptions = {},
  ) {
    super();
    this.#url = url;
    this.#WebSocket = WebSocketImpl;
    this.#opts = { baseMs, maxMs, maxQueue, random };
  }

  get queued(): number {
    return this.#queue.length;
  }

  connect(): this {
    this.#stopped = false;
    this.#open();
    return this;
  }

  /** Queues or sends a JSON message (the protocol version is added here). */
  send(message: OutgoingClientMessage): boolean {
    const data = encodeMessage(message);
    if (this.#socket?.readyState === OPEN) {
      this.#socket.send(data);
      this.bytesOut += data.length;
      return true;
    }
    if (this.#queue.length >= this.#opts.maxQueue) this.#queue.shift();
    this.#queue.push(data);
    return false;
  }

  /** Sends an encoded frame (string or bytes) now, or drops it if the socket is not open. */
  sendRaw(data: string | Uint8Array<ArrayBuffer>): boolean {
    if (this.#socket?.readyState !== OPEN) return false;
    this.#socket.send(data);
    this.bytesOut += typeof data === "string" ? data.length : data.byteLength;
    return true;
  }

  /** The player left: no reconnects, nothing queued survives. */
  close(code = 1000, reason = "bye"): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#queue.length = 0;
    const socket = this.#socket;
    this.#socket = null;
    socket?.close(code, reason);
    this.#setStatus("closed");
  }

  #setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.emit("status", status);
  }

  /** One validated message → the event of its type. */
  #dispatch(msg: ServerMessage): void {
    // `emit(msg.type, msg)`: the payload type is the union of all messages, and for the union of
    // all names that is what the table allows (see Bus.emit)
    this.emit(msg.type, msg);
  }

  #open(): void {
    this.#setStatus(this.#attempt ? "reconnecting" : "connecting");
    const socket = new this.#WebSocket(this.#url);
    socket.binaryType = "arraybuffer";
    this.#socket = socket;
    socket.onopen = () => {
      if (socket !== this.#socket) return;
      this.#attempt = 0;
      this.#setStatus("open");
      this.emit("open", undefined);
      for (let data = this.#queue[0]; data !== undefined; data = this.#queue[0]) {
        if (socket.readyState !== OPEN) break;
        this.#queue.shift();
        socket.send(data);
        this.bytesOut += data.length;
      }
    };
    socket.onmessage = (e: MessageEvent<unknown>) => {
      const data = e.data;
      if (data instanceof ArrayBuffer) {
        this.bytesIn += data.byteLength;
        this.emit("binary", data);
        return;
      }
      if (typeof data !== "string") return;
      this.bytesIn += data.length;
      const parsed = parseServerMessage(data);
      if (!parsed.ok) {
        this.invalidMessages += 1; // not ours to crash on
        this.emit("invalid", { reason: parsed.reason });
        return;
      }
      this.#dispatch(parsed.msg);
    };
    socket.onerror = () => {
      // always followed by "close", which decides what to do
    };
    socket.onclose = (e: CloseEvent) => {
      if (socket !== this.#socket) return; // an old socket we already replaced or closed
      this.#socket = null;
      this.emit("close", { code: e.code, reason: e.reason });
      if (this.#stopped) return this.#setStatus("closed");
      if (FATAL_CLOSE_CODES.has(e.code)) {
        this.#stopped = true;
        this.#setStatus("closed");
        this.emit("fatal", { code: e.code, reason: e.reason });
        return;
      }
      this.#attempt += 1;
      const cap = Math.min(this.#opts.maxMs, this.#opts.baseMs * 2 ** (this.#attempt - 1));
      this.retryInMs = Math.round(cap / 2 + this.#opts.random() * (cap / 2));
      this.#setStatus("reconnecting");
      this.emit("retry", { attempt: this.#attempt, delay: this.retryInMs });
      this.#timer = setTimeout(() => this.#open(), this.retryInMs);
    };
  }
}
