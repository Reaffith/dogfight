import assert from "node:assert/strict";
import { test } from "node:test";
import { Bus } from "@dogfight/shared/bus.ts";
import { CODECS } from "@dogfight/shared/codec/index.ts";
import { buildSnapshot } from "@dogfight/shared/net/snapshot.ts";
import { TICK_DT, TICK_MS } from "@dogfight/shared/protocol/protocol.ts";
import { ARENAS } from "@dogfight/shared/sim/arenas.ts";
import { HOLD } from "@dogfight/shared/sim/controls.ts";
import { addPlayer, spawnShipFor } from "@dogfight/shared/sim/players.ts";
import { World } from "@dogfight/shared/sim/world.ts";
import { NetGame } from "../src/net/net-game.ts";

/** A Connection stand-in: records what the client sends, lets the test push messages to it. */
class FakeConnection extends Bus {
  status = "open";
  bytesIn = 0;
  bytesOut = 0;
  raw = [];
  sent = [];
  sendRaw(data) {
    this.raw.push(data);
    return true;
  }
  send(msg) {
    this.sent.push(msg);
  }
  push(type, payload) {
    this.emit(type, type === "binary" ? payload : { type, ...payload });
  }
}

/**
 * Client and a miniature authoritative server in one loop, with a fixed one-way delay (in ticks)
 * each way. Returns the corrections the client measured.
 */
function play({ nondeterministic = false, ticks = 90, delay = 3 } = {}) {
  const arena = ARENAS.open; // three asteroids far from the spawn point: no collisions in 3 s
  const conn = new FakeConnection();
  let clock = 0;
  const game = new NetGame(conn, { arena, nondeterministic, now: () => clock });
  const controller = new AbortController(); // stops the 1 s ping timer at the end
  game.attach(controller.signal);

  const world = new World({ width: arena.width, height: arena.height, seed: 1 });
  addPlayer(world, { id: "me", name: "Me" });
  spawnShipFor(world, "me", { x: 1000, y: 560, angle: 0 });
  world.get(world.players.get("me").shipId).invulnerable = 0;
  const slots = new Map([["me", 0]]);
  conn.push("match", {
    you: 0,
    tick: 0,
    tickRate: 30,
    seed: 1,
    arena: "open",
    codec: "bin",
    players: [{ slot: 0, id: "me", name: "Me" }],
  });

  const toServer = []; // [arrivesAtTick, frame]
  const toClient = [];
  const queue = [];
  let ack = 0;
  let lastQueued = 0;
  for (let t = 1; t <= ticks; t++) {
    clock = t * TICK_MS;
    // client: one input per tick
    const turn = t % 40 < 20 ? 1 : -1;
    game.update(TICK_DT, { turn, thrust: t % 10 < 7, brake: false, fire: false });
    while (conn.raw.length) toServer.push([t + delay, conn.raw.shift()]);
    // server: inputs that have arrived, one step, a snapshot
    while (toServer.length && toServer[0][0] <= t) {
      const { seq, inputs } = CODECS.bin.decodeInput(toServer.shift()[1]);
      inputs.forEach((input, i) => {
        if (seq + i > lastQueued) queue.push({ seq: seq + i, input });
        lastQueued = Math.max(lastQueued, seq + i);
      });
    }
    const next = queue.shift();
    if (next) ack = next.seq;
    world.step(TICK_DT, new Map([["me", next ? { ...next.input, seq: next.seq } : HOLD]]));
    toClient.push([
      t + delay,
      CODECS.bin.encodeSnapshot(buildSnapshot(world, { tick: t, ack, slots })),
    ]);
    while (toClient.length && toClient[0][0] <= t) conn.push("binary", toClient.shift()[1].buffer);
    game.frame(clock);
  }
  controller.abort();
  return { game, corrections: game.net.history.correction };
}

test("prediction + reconciliation: with a deterministic integrate the corrections are ~0", () => {
  const { game, corrections } = play();
  assert.ok(corrections.length > 60);
  assert.ok(Math.max(...corrections) < 0.01, `max ${Math.max(...corrections)} px`); // f32 rounding only
  assert.ok(game.pending.length >= 5 && game.pending.length <= 8, `pending ${game.pending.length}`);
  const ship = [...game].find((e) => e.kind === "ship");
  assert.equal(ship.playerId, "p1", "the local ship is drawn from the prediction");
});

test("Math.random() in the client's integrate: the corrections grow", () => {
  const { corrections } = play({ nondeterministic: true });
  const mean = corrections.reduce((a, b) => a + b, 0) / corrections.length;
  assert.ok(mean > 0.1, `mean correction ${mean.toFixed(3)} px`);
});

test("remote entities are drawn in the past; stale snapshots are ignored", () => {
  const conn = new FakeConnection();
  let clock = 0;
  const game = new NetGame(conn, { arena: ARENAS.classic, interpDelayTicks: 3, now: () => clock });
  const controller = new AbortController();
  game.attach(controller.signal);
  conn.push("match", {
    you: 0,
    tick: 0,
    tickRate: 30,
    seed: 1,
    arena: "classic",
    codec: "bin",
    players: [{ slot: 1, id: "x", name: "X" }],
  });
  const snap = (tick, x) =>
    CODECS.bin.encodeSnapshot({
      type: "snapshot",
      tick,
      ack: 0,
      players: [],
      entities: [
        { id: 9, kind: "asteroid", x, y: 100, angle: 0, size: "large", shape: 1, hunter: false },
      ],
      events: [],
    }).buffer;
  for (let t = 1; t <= 10; t++) {
    clock = t * TICK_MS;
    conn.push("binary", snap(t, t * 10));
  }
  conn.push("binary", snap(4, 999)); // late duplicate: ignored
  clock = 10 * TICK_MS;
  game.frame(clock);
  const rock = game.get(9);
  assert.ok(Math.abs(rock.pos.x - 70) < 1e-6, `x = ${rock.pos.x} (tick 7 = 10 − 3)`);
  assert.equal(game.buffer.items.length, 10);
  controller.abort();
});
