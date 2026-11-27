import assert from "node:assert/strict";
import { test } from "node:test";
import { Asteroid } from "@dogfight/shared/sim/asteroid.js";
import { Bullet } from "@dogfight/shared/sim/bullet.js";
import { IDLE } from "@dogfight/shared/sim/controls.js";
import { homing, homingSystem } from "@dogfight/shared/sim/homing.js";
import { Pickup } from "@dogfight/shared/sim/pickup.js";
import { addPlayer, spawnShipFor } from "@dogfight/shared/sim/players.js";
import { Ship } from "@dogfight/shared/sim/ship.js";
import { World } from "@dogfight/shared/sim/world.js";

function setup() {
  const world = new World();
  addPlayer(world, { id: "p1", name: "You" });
  const ship = spawnShipFor(world, "p1", { x: 800, y: 450, angle: 0 });
  return { world, ship };
}

// ---------------------------------------------------------------- this
test("the bug: a detached method loses `this` (default binding → undefined in a module)", () => {
  const { ship } = setup();
  const fire = ship.fire; // a function value, no object to the left of the dot any more
  assert.throws(() => fire(), TypeError);
});

test("the bug as the browser shows it: the event system calls the listener with this = the target", () => {
  const { ship } = setup();
  const button = new EventTarget();
  let error = null;
  // what addEventListener does internally: listener.call(currentTarget, event)
  try {
    ship.fire.call(button, new Event("keydown"));
  } catch (e) {
    error = e;
  }
  assert.ok(error instanceof TypeError);
  assert.match(error.message, /private member #cooldown/);
});

test("fix 1: an arrow wrapper calls the method on the ship", () => {
  const { world, ship } = setup();
  const onKey = () => ship.fire();
  onKey.call(new EventTarget()); // the arrow ignores its own this; ship.fire() sets it
  world.step(1 / 60);
  assert.equal(world.count("bullet"), 1);
});

test("fix 2: bind returns a permanently bound copy — even .call can't change it", () => {
  const { world, ship } = setup();
  const bound = ship.fire.bind(ship);
  bound.call(new EventTarget());
  world.step(1 / 60);
  assert.equal(world.count("bullet"), 1);
});

test("fix 3: an arrow class field binds per instance — at the cost of one function per object", () => {
  class FieldShip extends Ship {
    fire = () => super.fire();
  }
  const world = new World();
  addPlayer(world, { id: "p1", name: "You" });
  const a = world.spawn(new FieldShip({ x: 100, y: 100, playerId: "p1" }));
  const b = world.spawn(new FieldShip({ x: 300, y: 300, playerId: "p1" }));
  const detached = a.fire;
  detached();
  world.step(1 / 60);
  assert.equal(world.count("bullet"), 1);
  assert.notEqual(a.fire, b.fire); // own property on every instance, not shared on the prototype
  assert.equal(Object.hasOwn(a, "fire"), true);
});

// ---------------------------------------------------------------- composition
test("homing is one component for two unrelated classes: a bullet and an asteroid both turn", () => {
  const world = new World();
  addPlayer(world, { id: "p1", name: "You" });
  const target = spawnShipFor(world, "p1", { x: 800, y: 200, angle: 0 });
  target.collides = false; // keep the test about steering only
  const bullet = world.spawn(new Bullet({ x: 600, y: 450, vx: 400, vy: 0, ttl: 5 }));
  const rock = world.spawn(new Asteroid({ x: 1000, y: 450, vx: -60, vy: 0, size: "small" }));
  bullet.homing = homing({ targets: ["ship"], turnRate: 3, range: 800 });
  rock.homing = homing({ targets: ["ship"], turnRate: 1, range: 800 });
  for (let i = 0; i < 20; i++) homingSystem(world, 1 / 60);
  assert.ok(bullet.vel.y < 0, "bullet turned up towards the ship");
  assert.ok(rock.vel.y < 0, "asteroid turned up towards the ship");
  assert.ok(Math.abs(bullet.vel.length() - 400) < 1e-9, "speed is kept");
  assert.equal(bullet.homing.targetId, target.id);
});

test("homing ignores the shooter's own ship", () => {
  const world = new World();
  addPlayer(world, { id: "p1", name: "You" });
  spawnShipFor(world, "p1", { x: 700, y: 450 });
  const b = world.spawn(new Bullet({ x: 600, y: 450, vx: 400, vy: 0 }));
  b.homing = homing({ targets: ["ship"], ignorePlayer: "p1" });
  homingSystem(world, 1 / 60);
  assert.equal(b.homing.targetId, null);
});

test("a pickup is collected by contact and becomes an effect on the ship", () => {
  const { world, ship } = setup();
  world.spawn(new Pickup({ x: 805, y: 450, effect: "shield" }));
  world.step(1 / 60);
  assert.equal(world.count("pickup"), 0);
  assert.ok(ship.effects.has("shield"));
  ship.invulnerable = 0;
  assert.equal(ship.damage(50), false);
  assert.equal(ship.hp, 100, "shield absorbs damage");
});

test("the pickup rule matches the component, not the class: an asteroid carrying `pickup` is collected", () => {
  const { world, ship } = setup();
  const rock = world.spawn(new Asteroid({ x: 820, y: 450, size: "small" }));
  rock.pickup = { effect: "rapid", duration: 6 };
  world.step(1 / 60);
  assert.ok(ship.effects.has("rapid"));
  assert.equal(rock.alive, false);
});

test("rapid fire shortens the cooldown; homing makes the ship's bullets home", () => {
  const { world, ship } = setup();
  ship.effects.set("rapid", 6);
  ship.effects.set("homing", 8);
  const fire = new Map([["p1", { ...IDLE, fire: true }]]);
  for (let i = 0; i < 30; i++) world.step(1 / 60, fire); // 0.5 s
  const bullets = [...world.ofKind("bullet")];
  assert.ok(bullets.length >= 5, `${bullets.length} bullets in 0.5 s`);
  assert.ok(bullets.every((b) => b.homing && b.homing.ignorePlayer === "p1"));
});
