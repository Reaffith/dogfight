import assert from "node:assert/strict";
import { test } from "node:test";
import { Asteroid } from "@dogfight/shared/sim/asteroid.js";
import { botControls } from "@dogfight/shared/sim/bot.js";
import { circlesOverlap, findCollisionsNaive } from "@dogfight/shared/sim/collision.js";
import { IDLE } from "@dogfight/shared/sim/controls.js";
import { Entity } from "@dogfight/shared/sim/entity.js";
import { createGame } from "@dogfight/shared/sim/game.js";
import { addPlayer, RESPAWN_DELAY, spawnShipFor } from "@dogfight/shared/sim/players.js";
import { World } from "@dogfight/shared/sim/world.js";
import { snapshot } from "../tools/fake-display.js";

const DT = 1 / 60;
const run = (world, seconds, inputs = new Map()) => {
  for (let i = 0; i < Math.round(seconds * 60); i++)
    world.step(DT, typeof inputs === "function" ? inputs() : inputs);
};

test("World is a Map underneath: spawn, get, size, iteration in insertion order", () => {
  const w = new World();
  const a = w.spawn(new Entity({ kind: "rock", radius: 5 }));
  const b = w.spawn(new Entity({ kind: "dust" }));
  assert.equal(w.size, 2);
  assert.equal(w.get(a.id), a);
  assert.deepEqual([...w], [a, b]);
  assert.equal(a.world, w);
});

test("ofKind is a lazy generator", () => {
  const w = new World();
  for (let i = 0; i < 5; i++) w.spawn(new Entity({ kind: i % 2 ? "b" : "a" }));
  const it = w.ofKind("a");
  assert.equal(typeof it.next, "function");
  assert.equal([...w.ofKind("a")].length, 3);
  assert.equal(w.count("b"), 2);
});

test("despawn is deferred: the entity stays until the end of the step", () => {
  const w = new World();
  const a = w.spawn(new Entity({ kind: "a" }));
  w.despawn(a.id);
  assert.equal(w.get(a.id), a); // still there, marked dead
  assert.equal(a.alive, false);
  assert.equal(w.count("a"), 0); // ofKind skips the dead
  w.step(DT);
  assert.equal(w.get(a.id), undefined);
});

test("spawning during a step is deferred: a new entity is not updated in the step that made it", () => {
  const w = new World();
  let updates = 0;
  class Spawner extends Entity {
    update() {
      if (!this.done) {
        this.done = true;
        const child = w.spawn(new Entity({ kind: "child" }));
        child.update = () => {
          updates += 1;
        };
      }
    }
  }
  w.spawn(new Spawner({ kind: "spawner" }));
  w.step(DT);
  assert.equal(w.count("child"), 1);
  assert.equal(updates, 0);
  w.step(DT);
  assert.equal(updates, 1);
});

test("collision detection is a swappable function returning pairs", () => {
  const near = [new Entity({ x: 0, y: 0, radius: 10 }), new Entity({ x: 15, y: 0, radius: 10 })];
  const far = new Entity({ x: 500, y: 500, radius: 10 });
  const pairs = findCollisionsNaive([...near, far], { width: 1600, height: 900 });
  assert.deepEqual(pairs, [near]);
  let called = 0;
  const w = new World({
    broadphase: () => {
      called += 1;
      return [];
    },
  });
  w.step(DT);
  assert.equal(called, 1);
});

test("circles touch through the seam of the torus", () => {
  const a = new Entity({ x: 2, y: 450, radius: 10 });
  const b = new Entity({ x: 1595, y: 450, radius: 10 });
  assert.equal(circlesOverlap(a, b, { width: 1600, height: 900 }), true);
});

test("Ship.fire spawns a bullet at the nose with the ship's velocity added; cooldown limits the rate", () => {
  const w = new World();
  addPlayer(w, { id: "p1", name: "You" });
  const ship = spawnShipFor(w, "p1", { x: 800, y: 450, angle: 0 });
  w.step(DT, new Map([["p1", { ...IDLE, fire: true }]]));
  const [bullet] = w.ofKind("bullet");
  assert.ok(bullet);
  assert.ok(Math.abs(bullet.pos.x - (ship.pos.x + 22)) < 1);
  assert.equal(bullet.ownerId, "p1");
  run(w, 0.2, new Map([["p1", { ...IDLE, fire: true }]]));
  assert.equal(w.count("bullet"), 1); // 0.25 s cooldown
  run(w, 0.1, new Map([["p1", { ...IDLE, fire: true }]]));
  assert.equal(w.count("bullet"), 2);
});

test("bullets don't hit their owner but do hit others; a kill scores 200 and respawns after 2 s", () => {
  const w = new World();
  addPlayer(w, { id: "p1", name: "You" });
  addPlayer(w, { id: "bot", name: "Bot" });
  const me = spawnShipFor(w, "p1", { x: 400, y: 450, angle: 0 });
  const bot = spawnShipFor(w, "bot", { x: 520, y: 450, angle: Math.PI });
  me.invulnerable = bot.invulnerable = 0;
  const fire = new Map([["p1", { ...IDLE, fire: true }]]);
  let t = 0;
  while (bot.alive && t < 10) {
    bot.invulnerable = 0;
    w.step(DT, fire);
    t += DT;
  }
  assert.equal(bot.alive, false);
  assert.equal(me.hp, 100);
  assert.equal(w.players.get("p1").score, 200);
  assert.equal(w.players.get("bot").deaths, 1);
  assert.equal(w.count("explosion"), 1);
  run(w, RESPAWN_DELAY - 0.1);
  assert.equal(w.count("ship"), 1);
  run(w, 0.2);
  assert.equal(w.count("ship"), 2);
  assert.notEqual(w.players.get("bot").shipId, bot.id);
});

test("a destroyed asteroid splits in two and scores for the shooter", () => {
  const w = new World();
  addPlayer(w, { id: "p1", name: "You" });
  const ship = spawnShipFor(w, "p1", { x: 300, y: 450, angle: 0 });
  w.spawn(new Asteroid({ x: 500, y: 450, size: "large" }));
  run(w, 2, new Map([["p1", { ...IDLE, fire: true }]]));
  assert.ok(ship.alive);
  assert.ok(w.players.get("p1").score >= 20);
  assert.ok([...w.ofKind("asteroid")].some((a) => a.size !== "large"));
});

test("asteroids bounce: total momentum is (almost) conserved", () => {
  const w = new World();
  const a = w.spawn(new Asteroid({ x: 700, y: 450, vx: 60, size: "medium" }));
  const b = w.spawn(new Asteroid({ x: 760, y: 450, vx: -60, size: "medium" }));
  const before = a.vel.scale(a.mass).add(b.vel.scale(b.mass));
  run(w, 1);
  const after = a.vel.scale(a.mass).add(b.vel.scale(b.mass));
  assert.ok(a.vel.x < 0 && b.vel.x > 0, "they moved apart");
  assert.ok(after.sub(before).length() < 1e-6);
});

test("the same seed and the same inputs give the same match", () => {
  const play = () => {
    const w = createGame({ seed: 11 });
    run(
      w,
      20,
      () =>
        new Map([
          ["bot", botControls(w, "bot")],
          ["p1", { ...IDLE, turn: 1, fire: true }],
        ]),
    );
    return snapshot(w);
  };
  assert.deepEqual(play(), play());
});

test("a full match runs for two minutes without throwing and keeps the field populated", () => {
  const w = createGame({ seed: 3 });
  run(
    w,
    120,
    () =>
      new Map([
        ["bot", botControls(w, "bot")],
        ["p1", { ...IDLE, thrust: true, turn: 1, fire: true }],
      ]),
  );
  assert.ok(w.count("asteroid") > 0);
  assert.ok(w.size < 200);
  assert.ok([...w].every((e) => Number.isFinite(e.pos.x) && Number.isFinite(e.pos.y)));
});
