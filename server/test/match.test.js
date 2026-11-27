import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CODECS } from "@dogfight/shared/codec/index.ts";
import { predictStep, shipState } from "@dogfight/shared/net/prediction.ts";
import { CLOSE, PROTOCOL_VERSION, TICK_DT } from "@dogfight/shared/protocol/protocol.ts";
import { ARENAS } from "@dogfight/shared/sim/arenas.ts";
import { Match } from "../src/match.ts";
import { NetSim } from "../src/netsim.ts";
import { joined, sleep, startTestServer, wsClient } from "./helpers.js";

const input = (o = {}) => ({ turn: 0, thrust: false, brake: false, fire: false, ...o });

/** A match with players whose "sockets" just collect what they are sent. */
function matchWith(names, { codec = "bin" } = {}) {
  const match = new Match({ arena: ARENAS.open, seed: 99 });
  const inbox = new Map();
  for (const name of names) {
    inbox.set(name, []);
    match.addPlayer({ id: name, name }, { codec, send: (data) => inbox.get(name).push(data) });
  }
  const last = (name) => CODECS[codec].decodeSnapshot(inbox.get(name).at(-1));
  return { match, inbox, last };
}

describe("Match", () => {
  test("slots, the welcome message, one snapshot per player per tick with its own ack", () => {
    const { match, inbox, last } = matchWith(["ann", "bo"]);
    assert.deepEqual(
      match.roster().map((p) => [p.slot, p.name]),
      [
        [0, "ann"],
        [1, "bo"],
      ],
    );
    const welcome = match.welcome("bo");
    assert.equal(welcome.you, 1);
    assert.equal(welcome.seed, 99);
    match.receiveInputs("ann", {
      seq: 1,
      inputs: [input({ thrust: true }), input({ thrust: true })],
    });
    match.step();
    match.step();
    assert.equal(inbox.get("ann").length, 2);
    assert.equal(last("ann").ack, 2);
    assert.equal(last("bo").ack, 0, "bo sent nothing");
    assert.equal(last("ann").tick, 2);
    match.removePlayer("ann");
    match.step();
    assert.equal(last("bo").players.length, 1);
    assert.equal(inbox.get("ann").length, 2);
  });

  test("late and clumped inputs: the server ship ends exactly where the client predicted", () => {
    const { match, last } = matchWith(["ann"]);
    match.step();
    const ship = match.world.get(match.world.players.get("ann").shipId);
    ship.invulnerable = 0;
    const start = {
      x: ship.pos.x,
      y: ship.pos.y,
      vx: ship.vel.x,
      vy: ship.vel.y,
      angle: ship.angle,
    };
    // the client's 40 inputs, and its own prediction of where they lead
    const inputs = Array.from({ length: 40 }, (_, i) =>
      input({ turn: (i % 5) - 2 > 0 ? 1 : -1, thrust: i % 3 !== 0 }),
    );
    let predicted = shipState({ ...start, cooldown: 0, rapid: 0 });
    for (const c of inputs) predicted = predictStep(predicted, c, TICK_DT, match.world).state;
    // the network: nothing for 3 ticks, then 4 at once, then one by one with gaps
    let sent = 0;
    const send = (n) => {
      match.receiveInputs("ann", { seq: sent + 1, inputs: inputs.slice(sent, sent + n) });
      sent += n;
    };
    for (let t = 0; t < 60; t++) {
      if (t === 3) send(4);
      else if (t > 3 && sent < 40 && t % 4 !== 0) send(Math.min(2, 40 - sent));
      match.step();
    }
    assert.equal(last("ann").ack, 40);
    assert.ok(
      match.counters.starved > 0 && match.counters.caughtUp > 0,
      JSON.stringify(match.counters),
    );
    // bit for bit, as long as nothing bumped into the ship (Open Space, seed 99: nothing did)
    assert.equal(ship.pos.x, predicted.pos.x);
    assert.equal(ship.pos.y, predicted.pos.y);
    assert.equal(ship.angle, predicted.angle);
  });

  test("a client cannot bank inputs: the queue is capped and each input is one step", () => {
    const { match } = matchWith(["ann"]);
    for (let i = 0; i < 10; i++)
      match.receiveInputs("ann", {
        seq: i * 16 + 1,
        inputs: Array(16).fill(input({ thrust: true })),
      });
    assert.equal(match.counters.inputsDropped, 160 - 16);
    match.receiveInputs("ann", { seq: 5, inputs: [input()] }); // an old seq is ignored
    match.step();
    assert.ok(match.counters.caughtUp <= 14);
  });

  test("events ride along for 3 ticks, so one lost snapshot loses nothing", () => {
    const { match, last } = matchWith(["ann"]);
    match.receiveInputs("ann", { seq: 1, inputs: [input({ fire: true })] });
    match.step();
    const fired = last("ann").events.filter((e) => e.type === "fired");
    assert.equal(fired.length, 1);
    match.step();
    match.step();
    assert.equal(last("ann").events.filter((e) => e.type === "fired").length, 1);
    match.step();
    assert.equal(last("ann").events.filter((e) => e.type === "fired").length, 0);
  });

  test("JSON and binary clients in one match get the same state", () => {
    const match = new Match({ arena: ARENAS.classic, seed: 3 });
    const got = { bin: null, json: null };
    match.addPlayer({ id: "a", name: "A" }, { codec: "bin", send: (d) => (got.bin = d) });
    match.addPlayer({ id: "b", name: "B" }, { codec: "json", send: (d) => (got.json = d) });
    match.step();
    const a = CODECS.bin.decodeSnapshot(got.bin);
    const b = CODECS.json.decodeSnapshot(got.json);
    assert.equal(a.entities.length, b.entities.length);
    assert.ok(typeof got.json === "string" && got.json.length > got.bin.byteLength * 2);
    const stats = match.stats();
    assert.ok(stats.snapshotBytes.bin > 0 && stats.snapshotBytes.json > stats.snapshotBytes.bin);
  });

  test("the tick timer keeps 30 Hz against an absolute schedule", async () => {
    const match = new Match({ arena: ARENAS.classic, seed: 1 });
    match.addPlayer({ id: "a", name: "A" }, { send: () => {} });
    match.start();
    await sleep(1000);
    match.stop();
    const s = match.stats();
    assert.ok(s.ticks >= 28 && s.ticks <= 31, `ticks ${s.ticks}`);
    assert.ok(s.jitterMs.p50 < 5, `jitter ${JSON.stringify(s.jitterMs)}`);
    assert.ok(s.tickMs.max < 30);
  });
});

describe("NetSim", () => {
  test("delays by lag/2 each way, keeps order under jitter, drops only lossy messages", async () => {
    let r = 0;
    const random = () => {
      r = (r * 9301 + 49297) % 233280;
      return r / 233280;
    };
    const net = new NetSim({ lag: 60, jitter: 40, drop: 50 }, { random });
    const got = [];
    const t0 = performance.now();
    for (let i = 0; i < 40; i++) net.deliver("out", () => got.push([i, performance.now() - t0]));
    let lost = 0;
    for (let i = 0; i < 200; i++) if (!net.deliver("in", () => {}, { lossy: true })) lost += 1;
    await sleep(120);
    assert.deepEqual(
      got.map(([i]) => i),
      [...Array(40).keys()],
      "never reordered",
    );
    assert.ok(got[0][1] >= 8, `first after ${got[0][1]} ms`);
    assert.ok(lost > 60 && lost < 140, `lost ${lost}/200`);
    net.close();
  });

  test("inactive: synchronous, nothing dropped", () => {
    const net = new NetSim();
    let ran = false;
    assert.equal(
      net.deliver("out", () => (ran = true), { lossy: true }),
      true,
    );
    assert.equal(ran, true);
    assert.deepEqual(net.set({ lag: 5000, jitter: -1, drop: 99 }), {
      lag: 1000,
      jitter: 0,
      drop: 50,
    });
  });
});

describe("the game over the WebSocket", () => {
  test("binary inputs in, binary snapshots out, ack advancing; ping/pong; netsim", async () => {
    const app = await startTestServer();
    try {
      const c = await joined(app.wsUrl, "classic-1-1", "Ann");
      const match = await c.next("match");
      assert.equal(match.you, 0);
      assert.equal(match.codec, "bin");
      for (let seq = 1; seq <= 5; seq++)
        c.socket.send(CODECS.bin.encodeInput({ seq, inputs: [input({ thrust: true })] }));
      let snap;
      for (let i = 0; i < 40; i++) {
        snap = await c.next("snapshot");
        if (snap.ack === 5) break;
      }
      assert.equal(snap.ack, 5);
      c.send({ type: "ping", t: 123.5 });
      assert.equal((await c.next("pong")).t, 123.5);
      c.send({ type: "netsim", lag: 80, jitter: 10, drop: 1 });
      assert.deepEqual(await c.next("netsim"), {
        v: PROTOCOL_VERSION,
        type: "netsim",
        lag: 80,
        jitter: 10,
        drop: 1,
      });
      const stats = await (await fetch(`${app.url}/api/stats`)).json();
      assert.equal(stats.matches[0].room, "classic-1-1");
      assert.equal(stats.matches[0].players, 1);
      c.socket.close();
      await c.closed;
      await sleep(20);
      assert.equal(
        app.rooms.get("classic-1-1").match,
        null,
        "the match ends when the room empties",
      );
    } finally {
      await app.close();
    }
  });

  test("?codec=json gets JSON snapshots and may send JSON inputs", async () => {
    const app = await startTestServer();
    try {
      const c = wsClient(`${app.wsUrl}?codec=json`);
      await c.opened;
      c.send({ type: "join", room: "duel-4", name: "Jo" });
      assert.equal((await c.next("match")).codec, "json");
      c.send({ type: "input", seq: 1, inputs: [input({ turn: 1 })] });
      let snap;
      for (let i = 0; i < 20 && snap?.ack !== 1; i++) snap = await c.next("snapshot");
      assert.equal(snap.ack, 1);
      assert.equal(typeof snap.entities[0].x, "number");
      c.socket.close();
    } finally {
      await app.close();
    }
  });

  test("a garbled binary input closes with 4002; binary before join with 4003", async () => {
    const app = await startTestServer();
    try {
      const a = await joined(app.wsUrl, "classic-1-1", "A");
      a.socket.send(new Uint8Array([1, 1, 0, 0, 0, 0, 1, 0xff]));
      assert.equal((await a.closed).code, CLOSE.BAD_SHAPE);
      const b = wsClient(app.wsUrl);
      await b.opened;
      b.socket.send(CODECS.bin.encodeInput({ seq: 1, inputs: [input()] }));
      assert.equal((await b.closed).code, CLOSE.NOT_JOINED);
    } finally {
      await app.close();
    }
  });
});
