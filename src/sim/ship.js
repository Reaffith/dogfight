/**
 * Ship physics. Pure functions of (state, controls, dt): no DOM, no canvas, no clock, no randomness.
 * The same inputs always produce the same state, which Lab 5 needs to run this code on the server too.
 *
 * Units: world pixels, seconds, radians. angle = 0 points along +x, the y axis points down.
 */
export const SHIP = Object.freeze({
  turnRate: 3.4, // rad/s ≈ 195°/s: a full turn in ~1.8 s
  thrust: 380, // px/s² along the heading
  reverse: 140, // px/s² backwards ("brake")
  drag: 0.55, // 1/s, linear: speed loses 55% per second with no thrust
  maxSpeed: 480, // px/s, hard cap
  radius: 14, // px, for drawing and (Lab 2) collisions
});

/** @returns {{x:number,y:number,vx:number,vy:number,angle:number,thrust:boolean}} */
export function createShip(x, y, angle = -Math.PI / 2) {
  return { x, y, vx: 0, vy: 0, angle, thrust: false };
}

/** Keeps an angle in (-π, π]. */
export function normalizeAngle(a) {
  const twoPi = 2 * Math.PI;
  let r = a % twoPi;
  if (r <= -Math.PI) r += twoPi;
  else if (r > Math.PI) r -= twoPi;
  return r;
}

/**
 * One simulation step: rotation → thrust along the heading → drag → speed clamp → position.
 * Semi-implicit (symplectic) Euler: velocity is updated first and the new velocity moves the ship.
 * Returns a new object; the input state is not mutated (the renderer keeps it as "previous").
 */
export function integrate(ship, controls, dt, p = SHIP) {
  const angle = normalizeAngle(ship.angle + controls.turn * p.turnRate * dt);

  let accel = 0;
  if (controls.thrust) accel = p.thrust;
  else if (controls.brake) accel = -p.reverse;

  let vx = ship.vx + Math.cos(angle) * accel * dt;
  let vy = ship.vy + Math.sin(angle) * accel * dt;

  const damping = Math.max(0, 1 - p.drag * dt);
  vx *= damping;
  vy *= damping;

  const speed = Math.hypot(vx, vy);
  if (speed > p.maxSpeed) {
    const k = p.maxSpeed / speed;
    vx *= k;
    vy *= k;
  }

  return {
    x: ship.x + vx * dt,
    y: ship.y + vy * dt,
    vx,
    vy,
    angle,
    thrust: controls.thrust,
  };
}
