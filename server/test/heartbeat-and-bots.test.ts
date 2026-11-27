import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { WebSocket } from "ws";
import { Bot } from "../src/bots.ts";
import { type Pingable, startHeartbeat } from "../src/heartbeat.ts";
import { Match } from "../src/match.ts";
import { TokenBucket } from "../src/ratelimit.ts";
import { startTestServer } from "./helpers.ts";

class FakeSocket implements Pingable {
  pings = 0;
  terminated = false;
  readonly answers: boolean;
  constructor(answers: boolean) {
    this.answers = answers;
  }
  ping() {
    this.pings += 1;
  }
  terminate() {
    this.terminated = true;
  }
}

describe("heartbeat (fake timers)", () => {
  afterEach(() => vi.useRealTimers());

  test("a socket that answers stays; one that misses two pongs in a row is terminated", () => {
    vi.useFakeTimers();
    const alive = new FakeSocket(true);
    const silent = new FakeSocket(false);
    const sockets = new Set([alive, silent]);
    const dead: FakeSocket[] = [];
    const hb = startHeartbeat(() => sockets, {
      intervalMs: 15_000,
      onDead: (s) => {
        dead.push(s);
        sockets.delete(s);
      },
    });
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(15_000);
      if (alive.answers) hb.pong(alive);
    }
    expect(silent.pings).toBe(2); // ping, ping, then the third interval terminates it
    expect(silent.terminated).toBe(true);
    expect(dead).toEqual([silent]);
    expect(alive.terminated).toBe(false);
    expect(alive.pings).toBe(4);
    hb.stop();
    vi.advanceTimersByTime(60_000);
    expect(alive.pings).toBe(4);
  });

  test("nothing happens before the first interval", () => {
    vi.useFakeTimers();
    const s = new FakeSocket(false);
    const hb = startHeartbeat(() => [s], { intervalMs: 1000 });
    vi.advanceTimersByTime(999);
    expect(s.pings).toBe(0);
    vi.advanceTimersByTime(1);
    expect(s.pings).toBe(1);
    hb.stop();
  });
});

describe("token bucket with the real clock faked", () => {
  afterEach(() => vi.useRealTimers());
  test("refills at `rate` per second of (fake) time", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const bucket = new TokenBucket(45, 90);
    let ok = 0;
    for (let i = 0; i < 200; i++) if (bucket.take()) ok += 1;
    expect(ok).toBe(90);
    vi.advanceTimersByTime(1000);
    ok = 0;
    for (let i = 0; i < 200; i++) if (bucket.take()) ok += 1;
    expect(ok).toBe(45);
  });
});

describe("bots", () => {
  test("eight bots fill a match, fly, fire and score — through receiveInputs, like people", () => {
    const match = new Match({ seed: 99 });
    for (let i = 0; i < 10; i++) match.addBot();
    expect(match.bots).toBe(8); // 8 slots, the 9th and 10th were refused
    expect(match.freeSlots).toBe(0);
    let fired = 0;
    match.world.on("fired", () => {
      fired += 1;
    });
    for (let t = 0; t < 30 * 20; t++) match.step();
    const stats = match.stats();
    expect(stats.bots).toBe(8);
    expect(stats.starved).toBe(0); // every bot had an input every tick
    expect(fired).toBeGreaterThan(100);
    const scores = [...match.world.players.values()].map((p) => p.score);
    expect(Math.max(...scores)).toBeGreaterThan(0);
    match.stop();
  });

  test("a bot's controls are a pure function of the world and its own seed", () => {
    const run = () => {
      const match = new Match({ seed: 5 });
      for (let i = 0; i < 4; i++) match.addBot();
      for (let t = 0; t < 300; t++) match.step();
      return [...match.world.players.values()].map((p) => [p.score, p.kills, p.deaths]);
    };
    expect(run()).toEqual(run());
  });

  test("removeBots frees the slots", () => {
    const match = new Match({ seed: 1 });
    match.addBot(new Bot(1));
    match.addBot(new Bot(2));
    expect(match.removeBots()).toBe(2);
    expect(match.freeSlots).toBe(8);
  });
});

describe("POST /api/rooms/:id/bots", () => {
  let srv: Awaited<ReturnType<typeof startTestServer>>;
  beforeAll(async () => {
    srv = await startTestServer();
  });
  afterAll(() => srv.close());

  test("adds bots to the room's match; a client in the room sees them in `players`", async () => {
    const socket = new WebSocket(srv.wsUrl);
    const messages: Array<{ type: string; players?: unknown[] }> = [];
    socket.on("message", (data, binary) => {
      if (!binary) messages.push(JSON.parse(String(data)));
    });
    await new Promise((r) => socket.once("open", r));
    socket.send(JSON.stringify({ v: 1, type: "join", room: "classic-1-1", name: "Ann" }));
    await vi.waitFor(() => expect(messages.some((m) => m.type === "match")).toBe(true));
    const res = await fetch(`${srv.url}/api/rooms/classic-1-1/bots`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ count: 3 }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ added: 3, bots: 3, players: 4 });
    await vi.waitFor(() =>
      expect(messages.some((m) => m.type === "players" && m.players?.length === 4)).toBe(true),
    );
    const bad = await fetch(`${srv.url}/api/rooms/classic-1-1/bots`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ count: 50 }),
    });
    expect(bad.status).toBe(400);
    const gone = await fetch(`${srv.url}/api/rooms/classic-1-1/bots`, { method: "DELETE" });
    expect(await gone.json()).toMatchObject({ removed: 3 });
    expect((await fetch(`${srv.url}/api/rooms/nope/bots`, { method: "DELETE" })).status).toBe(404);
    socket.close();
  });
});
