import assert from "node:assert/strict";
import { test } from "node:test";
import { Connection } from "../src/net/connection.ts";

/** A WebSocket stand-in the test drives by hand: open(), receive(), drop(code). */
class FakeSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    FakeSocket.instances.push(this);
  }
  send(data) {
    if (this.readyState !== 1) throw new Error("not open");
    this.sent.push(JSON.parse(data));
  }
  close(code = 1000, reason = "") {
    this.readyState = 3;
    this.closedWith = code;
    queueMicrotask(() => this.onclose?.({ code, reason }));
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(msg) {
    this.onmessage?.({ data: typeof msg === "string" ? msg : JSON.stringify(msg) });
  }
  drop(code = 1006, reason = "") {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const make = (opts = {}) => {
  FakeSocket.instances.length = 0;
  const conn = new Connection("ws://test/ws", {
    WebSocketImpl: FakeSocket,
    baseMs: 20,
    maxMs: 80,
    random: () => 0.5,
    ...opts,
  });
  const log = [];
  for (const type of ["status", "open", "close", "fatal", "retry", "chat", "roster", "invalid"])
    conn.on(type, (payload) => log.push([type, payload ?? null]));
  return { conn, log, socket: (i = -1) => FakeSocket.instances.at(i) };
};

test("queues while connecting; 'open' fires before the queue flushes, so join goes first", () => {
  const { conn, socket } = make();
  conn.on("open", () => conn.send({ type: "join", room: "r", name: "Ann" }));
  conn.connect();
  assert.equal(conn.send({ type: "chat", text: "queued" }), false);
  assert.equal(conn.queued, 1);
  socket().open();
  assert.deepEqual(socket().sent, [
    { v: 1, type: "join", room: "r", name: "Ann" },
    { v: 1, type: "chat", text: "queued" },
  ]);
  assert.equal(conn.send({ type: "chat", text: "live" }), true);
  assert.equal(conn.queued, 0);
});

test("the queue is bounded: the oldest messages go first", () => {
  const { conn, socket } = make({ maxQueue: 3 });
  conn.connect();
  for (let i = 0; i < 5; i++) conn.send({ type: "chat", text: String(i) });
  socket().open();
  assert.deepEqual(
    socket().sent.map((m) => m.text),
    ["2", "3", "4"],
  );
});

test("messages are parsed by the shared schema and dispatched by type; garbage is ignored", () => {
  const { conn, log, socket } = make();
  conn.connect();
  socket().open();
  const from = { id: "ab12cd34", name: "Ann" };
  socket().receive({ v: 1, type: "chat", from, text: "hi", t: 1 });
  socket().receive("{not json");
  socket().receive({ v: 1, nope: true });
  socket().receive({ v: 1, type: "chat", text: "no sender" }); // fails the schema
  socket().receive({ v: 2, type: "chat", from, text: "future", t: 1 });
  assert.deepEqual(
    log.filter(([t]) => t === "chat"),
    [["chat", { type: "chat", from, text: "hi", t: 1 }]],
  );
  assert.equal(log.filter(([t]) => t === "invalid").length, 4);
  assert.equal(conn.invalidMessages, 4);
});

test("an unexpected close reconnects with growing, capped, jittered delays", async () => {
  const { conn, log, socket } = make();
  conn.connect();
  socket(0).open();
  socket(0).drop(1006);
  assert.equal(conn.status, "reconnecting");
  // equal jitter with random()=0.5: cap/2 + 0.5·cap/2 = 0.75·cap; caps 20, 40, 80, 80
  const delays = [];
  for (let i = 0; i < 4; i++) {
    delays.push(conn.retryInMs);
    await sleep(conn.retryInMs + 15);
    socket().drop(1006); // the server is still down
  }
  assert.deepEqual(delays, [15, 30, 60, 60]);
  await sleep(conn.retryInMs + 15);
  socket().open(); // back up
  assert.equal(conn.status, "open");
  assert.equal(FakeSocket.instances.length, 6);
  socket().drop(1006);
  assert.equal(conn.retryInMs, 15, "a successful open resets the backoff");
  conn.close();
  assert.deepEqual(
    log.filter(([t]) => t === "status").map(([, s]) => s),
    ["connecting", "open", "reconnecting", "open", "reconnecting", "closed"],
  );
});

test("fatal close codes do not reconnect", async () => {
  const { conn, log, socket } = make();
  conn.connect();
  socket().open();
  socket().drop(4004, "Duel is full");
  await sleep(60);
  assert.equal(FakeSocket.instances.length, 1);
  assert.equal(conn.status, "closed");
  assert.deepEqual(
    log.find(([t]) => t === "fatal"),
    ["fatal", { code: 4004, reason: "Duel is full" }],
  );
});

test("close() stops everything: no reconnect, the queue is cleared", async () => {
  const { conn, socket } = make();
  conn.connect();
  conn.send({ type: "chat", text: "never sent" });
  conn.close();
  assert.equal(conn.queued, 0);
  await sleep(60);
  assert.equal(FakeSocket.instances.length, 1);
  assert.equal(socket().closedWith, 1000);
  assert.equal(conn.status, "closed");
});
