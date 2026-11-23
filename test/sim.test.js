import assert from "node:assert/strict";
import { test } from "node:test";
import { interpolateShip, lerpAngle, lerpWrapped } from "../src/render/interpolate.js";
import { ARENA, wrap, wrapCoord } from "../src/sim/arena.js";
import { createShip, integrate, normalizeAngle, SHIP } from "../src/sim/ship.js";

const idle = { turn: 0, thrust: false, brake: false };
const thrust = { turn: 0, thrust: true, brake: false };

test("integrate is pure: no mutation, same input → same output", () => {
  const ship = Object.freeze(createShip(100, 100, 0.3));
  const a = integrate(ship, thrust, 1 / 60);
  const b = integrate(ship, thrust, 1 / 60);
  assert.deepEqual(a, b);
  assert.notEqual(a, ship);
});

test("a ship at rest without input stays where it is", () => {
  const ship = createShip(100, 100);
  assert.deepEqual(integrate(ship, idle, 1 / 60), { ...ship, thrust: false });
});

test("thrust accelerates along the heading (angle 0 = +x)", () => {
  const s = integrate(createShip(0, 0, 0), thrust, 1 / 60);
  assert.ok(s.vx > 0);
  assert.ok(Math.abs(s.vy) < 1e-12);
});

test("speed never exceeds maxSpeed", () => {
  let s = createShip(0, 0, 0);
  for (let i = 0; i < 60 * 20; i++) s = integrate(s, thrust, 1 / 60);
  assert.ok(Math.hypot(s.vx, s.vy) <= SHIP.maxSpeed + 1e-9);
  assert.ok(Math.hypot(s.vx, s.vy) > SHIP.maxSpeed - 1);
});

test("drag stops a coasting ship", () => {
  let s = { ...createShip(0, 0, 0), vx: 300 };
  for (let i = 0; i < 60 * 15; i++) s = integrate(s, idle, 1 / 60);
  assert.ok(Math.abs(s.vx) < 1);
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
  const s = wrap({ ...createShip(0, 0), x: ARENA.width + 5, y: -3 });
  assert.equal(s.x, 5);
  assert.equal(s.y, ARENA.height - 3);
  const inside = createShip(10, 10);
  assert.equal(wrap(inside), inside);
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
  const p = interpolateShip(
    { x: 1598, y: 10, angle: 0 },
    { x: 2, y: 10, angle: 0, thrust: true },
    0.5,
    ARENA,
  );
  assert.equal(p.x, 1600);
});
