import assert from "node:assert/strict";
import { test } from "node:test";
import { Asteroid } from "@dogfight/shared/sim/asteroid.js";
import { Bullet } from "@dogfight/shared/sim/bullet.js";
import { Entity } from "@dogfight/shared/sim/entity.js";
import { Explosion } from "@dogfight/shared/sim/explosion.js";
import { Pickup } from "@dogfight/shared/sim/pickup.js";
import { mulberry32 } from "@dogfight/shared/sim/random.js";
import { Ship } from "@dogfight/shared/sim/ship.js";
import { Vector2 } from "@dogfight/shared/sim/vector.js";

test("Vector2 methods are pure: a.add(b) changes neither a nor b", () => {
  const a = new Vector2(1, 2);
  const b = new Vector2(3, 4);
  const c = a.add(b);
  assert.deepEqual([a.x, a.y, b.x, b.y, c.x, c.y], [1, 2, 3, 4, 4, 6]);
  assert.deepEqual(a.sub(b), new Vector2(-2, -2));
  assert.deepEqual(a.scale(2), new Vector2(2, 4));
  assert.equal(a.dot(b), 11);
  assert.equal(b.length(), 5);
  assert.deepEqual(b.normalize(), new Vector2(0.6, 0.8));
  assert.deepEqual(new Vector2().normalize(), new Vector2(0, 0)); // no NaN
});

test("Vector2.fromAngle and rotate agree (y points down)", () => {
  const v = Vector2.fromAngle(Math.PI / 2, 2);
  assert.ok(Math.abs(v.x) < 1e-12 && Math.abs(v.y - 2) < 1e-12);
  const r = new Vector2(1, 0).rotate(Math.PI / 2);
  assert.ok(Math.abs(r.x) < 1e-12 && Math.abs(r.y - 1) < 1e-12);
});

test("ids come from a private static counter: unique, increasing, read-only", () => {
  const a = new Entity();
  const b = new Bullet({ x: 0, y: 0, vx: 1, vy: 0 });
  assert.ok(b.id > a.id);
  assert.equal(Object.keys(a).includes("id"), false); // not an own property: a getter over #id
  assert.throws(() => {
    a.id = 5;
  }, TypeError); // modules are strict: assigning to a getter-only accessor throws
});

test("inheritance is one level deep: every kind extends Entity directly", () => {
  for (const C of [Ship, Bullet, Asteroid, Pickup, Explosion]) {
    assert.equal(Object.getPrototypeOf(C.prototype), Entity.prototype, C.name);
  }
  assert.equal(Object.getPrototypeOf(Entity.prototype), Object.prototype);
});

test("methods live on the prototype: a thousand bullets share one update", () => {
  const bullets = Array.from({ length: 1000 }, () => new Bullet({ x: 0, y: 0, vx: 1, vy: 0 }));
  assert.ok(bullets.every((b) => b.update === Bullet.prototype.update));
  assert.equal(Object.hasOwn(bullets[0], "update"), false);
});

test("Ship #hp is private; hp is a getter without a setter", () => {
  const ship = new Ship({ x: 0, y: 0 });
  assert.equal(ship.hp, 100);
  assert.throws(() => {
    ship.hp = 1000;
  }, TypeError);
  assert.equal(Object.keys(ship).includes("hp"), false);
  ship.invulnerable = 0;
  ship.damage(30);
  assert.equal(ship.hp, 70);
});

test("Bullet dies after its TTL", () => {
  const b = new Bullet({ x: 0, y: 0, vx: 100, vy: 0, ttl: 0.1 });
  for (let i = 0; i < 5; i++) b.update(1 / 60);
  assert.equal(b.alive, true);
  for (let i = 0; i < 2; i++) b.update(1 / 60);
  assert.equal(b.alive, false);
});

test("Asteroid #hp: three bullets break a large one", () => {
  const a = new Asteroid({ x: 0, y: 0, size: "large" });
  assert.equal(a.damage(20), false);
  assert.equal(a.damage(20), false);
  assert.equal(a.damage(20), true);
  assert.equal(a.alive, false);
});

test("Pickup is stationary; Explosion particles fade out", () => {
  const p = new Pickup({ x: 50, y: 60, effect: "shield" });
  p.update(1);
  assert.deepEqual([p.pos.x, p.pos.y], [50, 60]);
  assert.deepEqual(p.pickup, { effect: "shield", duration: 6 });
  const e = new Explosion({ x: 0, y: 0, count: 10, random: mulberry32(1), duration: 0.5 });
  assert.equal(e.particles.length, 10);
  assert.equal(e.collides, false);
  for (let i = 0; i < 40; i++) e.update(1 / 60);
  assert.equal(e.alive, false);
});
