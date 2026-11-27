import assert from "node:assert/strict";
import { CLOSE } from "@dogfight/shared/protocol/protocol.ts";
import { afterAll as after, beforeAll as before, describe, test } from "vitest";
import { WebSocket } from "ws";
import { joined, sleep, startTestServer, wsClient } from "./helpers.ts";

describe("WebSocket: rooms, roster, chat", () => {
  let app;
  before(async () => {
    app = await startTestServer();
  });
  after(() => app.close());

  test("two players join one room, see each other and chat", async () => {
    const ann = await joined(app.wsUrl, "classic-1-1", "Ann");
    assert.equal(ann.welcome.room.id, "classic-1-1");
    assert.deepEqual(
      ann.welcome.players.map((p) => p.name),
      ["Ann"],
    );

    const bo = await joined(app.wsUrl, "classic-1-1", "Bo");
    assert.deepEqual(
      bo.welcome.players.map((p) => p.name),
      ["Ann", "Bo"],
    );
    assert.equal(
      bo.inbox.filter((m) => m.type === "roster").length,
      0,
      "the newcomer gets welcome, not a roster broadcast",
    );
    const roster = await ann.next("roster");
    assert.deepEqual(
      roster.players.map((p) => p.name),
      ["Ann", "Bo"],
    );
    assert.deepEqual(roster.change, { kind: "join", player: { id: bo.welcome.id, name: "Bo" } });

    bo.send({ type: "chat", text: "  привіт  " });
    const [toAnn, toBo] = await Promise.all([ann.next("chat"), bo.next("chat")]);
    assert.equal(toAnn.text, "привіт");
    assert.deepEqual(toAnn.from, { id: bo.welcome.id, name: "Bo" });
    assert.deepEqual(toBo, toAnn);

    bo.socket.terminate(); // no close frame: a crashed tab
    const left = await ann.next("roster");
    assert.deepEqual(left.change, {
      kind: "leave",
      player: { id: bo.welcome.id, name: "Bo" },
      reason: "disconnected",
    });
    assert.equal(app.rooms.get("classic-1-1").size, 1);
    ann.socket.close();
    await ann.closed;
  });

  test("leave, then join another room on the same socket", async () => {
    const c = await joined(app.wsUrl, "open-space-3", "Cy");
    c.send({ type: "leave" });
    await sleep(30);
    assert.equal(app.rooms.get("open-space-3").size, 0);
    c.send({ type: "join", room: "asteroid-belt-2", name: "Cy" });
    assert.equal((await c.next("welcome")).room.id, "asteroid-belt-2");
    c.socket.close();
  });

  test("a full room and a missing room are refused with 4004", async () => {
    const a = await joined(app.wsUrl, "duel-4", "A");
    const b = await joined(app.wsUrl, "duel-4", "B");
    const c = wsClient(app.wsUrl);
    await c.opened;
    c.send({ type: "join", room: "duel-4", name: "C" });
    assert.deepEqual(await c.closed, { code: CLOSE.ROOM_UNAVAILABLE, reason: "Duel is full" });
    const d = wsClient(app.wsUrl);
    await d.opened;
    d.send({ type: "join", room: "nowhere", name: "D" });
    assert.equal((await d.closed).code, CLOSE.ROOM_UNAVAILABLE);
    a.socket.close();
    b.socket.close();
  });

  test("the slow-client policy: drop non-critical, keep critical, close far behind", () => {
    const sent = [];
    const closed = [];
    const fake = (bufferedAmount) => ({
      readyState: WebSocket.OPEN,
      bufferedAmount,
      send: (d) => sent.push([bufferedAmount, d]),
      close: (code) => closed.push(code),
    });
    const limit = app.config.slowClientBytes;
    const before = app.stats.dropped;
    assert.equal(app.ws.sendTo(fake(0), "chat"), true);
    assert.equal(app.ws.sendTo(fake(limit + 1), "chat"), false, "non-critical is dropped");
    assert.equal(
      app.ws.sendTo(fake(limit + 1), "roster", { critical: true }),
      true,
      "critical still goes",
    );
    assert.equal(app.ws.sendTo(fake(limit * 8 + 1), "roster", { critical: true }), false);
    assert.deepEqual(closed, [CLOSE.SLOW_CLIENT]);
    assert.equal(app.stats.dropped - before, 1);
    assert.equal(sent.length, 2);
  });
});

describe("WebSocket: protocol violations close with a code", () => {
  let app;
  before(async () => {
    app = await startTestServer({
      JOIN_TIMEOUT_MS: "150",
      MSG_RATE: "1", // refills 1 token/s: the test is not at the mercy of scheduling
      MSG_BURST: "5",
      MAX_PAYLOAD: "1024",
    });
  });
  after(() => app.close());

  async function closeCodeFor(...frames) {
    const c = wsClient(app.wsUrl);
    await c.opened;
    for (const f of frames) c.socket.send(f);
    return (await c.closed).code;
  }
  const json = (o) => JSON.stringify({ v: 1, ...o });

  test("no join within JOIN_TIMEOUT_MS → 4008", async () => {
    const c = wsClient(app.wsUrl);
    await c.opened;
    const t0 = performance.now();
    assert.deepEqual(await c.closed, { code: CLOSE.JOIN_TIMEOUT, reason: "join timeout" });
    assert.ok(performance.now() - t0 >= 120);
  });

  test("bad JSON 4000, unknown type 4001, bad shape 4002, not joined 4003, bad version 4005", async () => {
    assert.equal(await closeCodeFor("{nope"), CLOSE.BAD_JSON);
    assert.equal(await closeCodeFor(json({ type: "fire" })), CLOSE.UNKNOWN_TYPE);
    assert.equal(await closeCodeFor(json({ type: "join", room: 7, name: "x" })), CLOSE.BAD_SHAPE);
    assert.equal(await closeCodeFor(Buffer.from([1, 2, 3])), CLOSE.BAD_SHAPE, "binary frame");
    assert.equal(await closeCodeFor(json({ type: "chat", text: "hi" })), CLOSE.NOT_JOINED);
    assert.equal(await closeCodeFor(JSON.stringify({ v: 9, type: "leave" })), CLOSE.BAD_VERSION);
  });

  test("over maxPayload → ws closes with 1009 before we ever parse it", async () => {
    const c = await joined(app.wsUrl, "classic-1-1", "Big");
    c.send({ type: "chat", text: "x".repeat(2048) });
    assert.equal((await c.closed).code, CLOSE.TOO_BIG);
    await sleep(20);
    assert.equal(app.rooms.get("classic-1-1").size, 0, "and the player left the room");
  });

  test("more than the token bucket allows → 4029", async () => {
    const c = await joined(app.wsUrl, "classic-1-1", "Spam"); // the join cost one token
    for (let i = 0; i < 10; i++) c.send({ type: "chat", text: `spam ${i}` });
    assert.equal((await c.closed).code, CLOSE.RATE_LIMITED);
    const chats = c.inbox.filter((m) => m.type === "chat").length;
    assert.equal(chats, 4, "the burst (5 − 1 for join) got through, the rest did not");
  });

  test("a non-WebSocket path is not upgraded", async () => {
    const c = wsClient(`ws://127.0.0.1:${app.port}/elsewhere`);
    await assert.rejects(c.opened);
  });
});

describe("WebSocket: heartbeat and shutdown", () => {
  test("a client that stops answering pings is terminated; a live one is not", async () => {
    const app = await startTestServer({ HEARTBEAT_MS: "60" });
    try {
      const alive = await joined(app.wsUrl, "classic-1-1", "Alive");
      const dead = wsClient(app.wsUrl, { autoPong: false }); // a laptop with its lid closed
      await dead.opened;
      dead.send({ type: "join", room: "classic-1-1", name: "Zombie" });
      await dead.next("welcome");
      const { code } = await dead.closed;
      assert.equal(code, 1006, "terminated: no close frame");
      await sleep(20);
      const leave = alive.inbox.find((m) => m.type === "roster" && m.change.kind === "leave");
      assert.deepEqual(leave.change.player.name, "Zombie");
      assert.equal(leave.change.reason, "disconnected");
      await sleep(200); // several more heartbeats
      assert.equal(app.rooms.get("classic-1-1").size, 1);
      assert.equal(alive.socket.readyState, WebSocket.OPEN);
    } finally {
      await app.close();
    }
  });

  test("close(): 1001 to every client, rooms emptied, idempotent", async () => {
    const app = await startTestServer();
    const a = await joined(app.wsUrl, "classic-1-1", "A");
    const b = wsClient(app.wsUrl); // connected, never joined
    await b.opened;
    await Promise.all([app.close(), app.close()]);
    assert.deepEqual(await a.closed, { code: CLOSE.GOING_AWAY, reason: "server shutting down" });
    assert.equal((await b.closed).code, CLOSE.GOING_AWAY);
    assert.equal(app.rooms.players, 0);
    await assert.rejects(fetch(app.url));
  });
});
