import assert from "node:assert/strict";
import { test } from "node:test";
import { lerpAngle, lerpWrapped } from "@dogfight/shared/net/interpolate.ts";
import { ARENA, torusDelta, wrapCoord, wrapPosition } from "@dogfight/shared/sim/arena.ts";
import { IDLE } from "@dogfight/shared/sim/controls.ts";
import { integrate, normalizeAngle, SHIP } from "@dogfight/shared/sim/ship.ts";
import { Vector2 } from "@dogfight/shared/sim/vector.ts";

const body = (x, y, angle = 0, vx = 0, vy = 0) => ({
  pos: new Vector2(x, y),
  vel: new Vector2(vx, vy),
  angle,
});
const thrust = { ...IDLE, thrust: true };

test("integrate is pure: no mutation, same input → same output", () => {
  const b = Object.freeze(body(100, 100, 0.3));
  const a1 = integrate(b, thrust, 1 / 60);
  const a2 = integrate(b, thrust, 1 / 60);
  assert.deepEqual(a1, a2);
  assert.equal(b.pos.x, 100);
});

test("a ship at rest without input stays where it is", () => {
  const next = integrate(body(100, 100), IDLE, 1 / 60);
  assert.deepEqual([next.pos.x, next.pos.y, next.vel.length()], [100, 100, 0]);
});

test("thrust accelerates along the heading (angle 0 = +x)", () => {
  const next = integrate(body(0, 0, 0), thrust, 1 / 60);
  assert.ok(next.vel.x > 0);
  assert.ok(Math.abs(next.vel.y) < 1e-12);
});

test("speed never exceeds maxSpeed", () => {
  let b = body(0, 0, 0);
  for (let i = 0; i < 60 * 20; i++) b = integrate(b, thrust, 1 / 60);
  assert.ok(b.vel.length() <= SHIP.maxSpeed + 1e-9);
  assert.ok(b.vel.length() > SHIP.maxSpeed - 1);
});

test("drag stops a coasting ship", () => {
  let b = body(0, 0, 0, 300, 0);
  for (let i = 0; i < 60 * 15; i++) b = integrate(b, IDLE, 1 / 60);
  assert.ok(b.vel.length() < 1);
});

test("normalizeAngle keeps the heading in (-π, π]", () => {
  for (const a of [0, Math.PI, -Math.PI, 3 * Math.PI, -7.5, 100]) {
    const r = normalizeAngle(a);
    assert.ok(r > -Math.PI - 1e-12 && r <= Math.PI + 1e-12, String(a));
    assert.ok(Math.abs(Math.sin(r) - Math.sin(a)) < 1e-9);
  }
});

test("wrap-around: leaving one edge enters the opposite one", () => {
  assert.equal(wrapCoord(-1, 100), 99);
  assert.equal(wrapCoord(100, 100), 0);
  const p = wrapPosition(new Vector2(ARENA.width + 5, -3));
  assert.deepEqual([p.x, p.y], [5, ARENA.height - 3]);
  const inside = new Vector2(10, 10);
  assert.equal(wrapPosition(inside), inside); // unchanged → same object, no allocation
});

test("torusDelta takes the short way through the seam", () => {
  const d = torusDelta(new Vector2(1590, 10), new Vector2(10, 890));
  assert.deepEqual([d.x, d.y], [20, -20]);
});

test("lerpAngle takes the short way across ±π", () => {
  const a = (179 * Math.PI) / 180;
  const b = (-179 * Math.PI) / 180;
  const mid = lerpAngle(a, b, 0.5);
  assert.ok(Math.abs(Math.abs(normalizeAngle(mid)) - Math.PI) < 1e-9); // 180°, not 0°
});

test("lerpWrapped crosses the seam instead of sweeping across the arena", () => {
  assert.equal(lerpWrapped(1598, 2, 0.5, 1600), 1600);
  assert.equal(lerpWrapped(10, 20, 0.5, 1600), 15);
});
