import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { type OutgoingHttpHeaders, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODECS } from "@dogfight/shared/codec/index.ts";
import { type ClientOptions, WebSocket } from "ws";
import { loadConfig } from "../src/config.ts";
import { startServer } from "../src/index.ts";
import { type Logger, silentLogger } from "../src/logger.ts";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * A throwaway directory tree: public/ is the static root, secret.txt sits next to it (the
 * traversal tests try to reach it), logs/ receives match logs.
 */
export function makeTree() {
  const dir = mkdtempSync(join(tmpdir(), "dogfight-test-"));
  const pub = join(dir, "public");
  mkdirSync(join(pub, "assets"), { recursive: true });
  mkdirSync(join(pub, "docs"), { recursive: true });
  writeFileSync(join(pub, "index.html"), "<!doctype html><title>dogfight</title>");
  writeFileSync(join(pub, "app.js"), "export const x = 1;");
  writeFileSync(join(pub, "style.css"), "body{}");
  writeFileSync(join(pub, "ship.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(pub, "data.bin"), Buffer.alloc(3));
  writeFileSync(join(pub, "assets", "index-Ab12_c.js"), "console.log(1)");
  writeFileSync(join(pub, "docs", "index.html"), "<p>docs</p>");
  writeFileSync(join(dir, "secret.txt"), "TOP SECRET");
  return { dir, pub, logs: join(dir, "logs") };
}

/** Starts a real server on a random port with test-friendly settings; `env` overrides them. */
export async function startTestServer(
  env: Record<string, string> = {},
  { log = silentLogger }: { log?: Logger } = {},
) {
  const tree = makeTree();
  const config = loadConfig({
    PORT: "0",
    HOST: "127.0.0.1",
    STATIC_DIR: tree.pub,
    LOG_DIR: tree.logs,
    LOG_LEVEL: "silent",
    ...env,
  });
  const app = await startServer(config, { log });
  return { ...app, config, tree, wsUrl: `ws://127.0.0.1:${app.port}/ws` };
}

export interface RawResponse {
  status: number | undefined;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** An HTTP request whose path is sent exactly as given — fetch() would normalise "../" away. */
export function rawRequest(
  port: number,
  path: string,
  {
    method = "GET",
    headers = {},
    body,
  }: { method?: string; headers?: OutgoingHttpHeaders; body?: string | Buffer } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }),
      );
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** Anything a test client receives: a parsed JSON message or a decoded snapshot. Loosely typed on purpose. */
export type Received = { type: string } & Record<string, unknown>;

export interface TestClient {
  readonly socket: WebSocket;
  readonly opened: Promise<void>;
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly inbox: Received[];
  welcome: Received | null;
  send(msg: string | Record<string, unknown>): void;
  next(type: string, timeoutMs?: number): Promise<Received>;
}

/**
 * A test WebSocket client: messages (JSON, or decoded binary snapshots) land in an inbox; `next(type)` waits for the next one of that
 * type. `closed` resolves with { code, reason }.
 */
export function wsClient(url: string, options?: ClientOptions): TestClient {
  const socket = new WebSocket(url, options);
  const inbox: Received[] = [];
  const waiters: Array<{ type: string; resolve: (m: Received) => void }> = [];
  socket.on("error", () => {}); // the tests look at close codes, not at errors
  socket.on("message", (data, isBinary) => {
    // binary frames are snapshots (Lab 5); everything else is JSON
    const msg: Received = isBinary
      ? { ...CODECS.bin.decodeSnapshot(data) }
      : JSON.parse(String(data));
    const i = waiters.findIndex((w) => w.type === msg.type);
    const waiter = i >= 0 ? waiters.splice(i, 1)[0] : undefined;
    if (waiter) waiter.resolve(msg);
    else inbox.push(msg);
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    socket.on("close", (code, reason) => resolve({ code, reason: reason.toString() })),
  );
  const opened = new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
  });
  return {
    socket,
    opened,
    closed,
    inbox,
    welcome: null,
    send(msg: string | Record<string, unknown>) {
      socket.send(typeof msg === "string" ? msg : JSON.stringify({ v: 1, ...msg }));
    },
    next(type: string, timeoutMs = 2000): Promise<Received> {
      const i = inbox.findIndex((m) => m.type === type);
      const found = i >= 0 ? inbox.splice(i, 1)[0] : undefined;
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`no "${type}" in ${timeoutMs} ms`)),
          timeoutMs,
        );
        waiters.push({
          type,
          resolve: (m) => {
            clearTimeout(timer);
            resolve(m);
          },
        });
      });
    },
  };
}

/** Connects, joins `room` as `name`, and returns the client once "welcome" has arrived. */
export async function joined(url: string, room: string, name: string) {
  const c = wsClient(url);
  await c.opened;
  c.send({ type: "join", room, name });
  c.welcome = await c.next("welcome");
  return c;
}
