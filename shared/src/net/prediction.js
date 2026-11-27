import { wrapPosition } from "../sim/arena.js";
import { integrate, WEAPON } from "../sim/ship.js";
import { Vector2 } from "../sim/vector.js";

/**
 * Client-side prediction, as pure functions (the client wires them to the network; tests call them
 * directly). The local ship is moved with the very `integrate` the server's Ship.update runs, so with
 * the same state and the same inputs the result is the same — bit for bit, if the state is exact.
 */

/** The predicted part of a ship: its motion and its weapon. */
export function shipState(e) {
  return {
    pos: new Vector2(e.x, e.y),
    vel: new Vector2(e.vx, e.vy),
    angle: e.angle,
    cooldown: e.cooldown,
    rapid: e.rapid > 0,
  };
}

/**
 * One step of one input: integrate, wrap, then the weapon (the order of Ship.update). Returns the
 * new state and the bullet it fired, if any ({ pos, vel } at the muzzle, as Ship.fire makes it).
 */
export function predictStep(state, input, dt, arena, step = integrate) {
  const next = step(state, input, dt);
  let cooldown = Math.max(0, state.cooldown - dt);
  let shot = null;
  if (input.fire && cooldown <= 0) {
    cooldown = state.rapid ? WEAPON.rapidCooldown : WEAPON.cooldown;
    const dir = Vector2.fromAngle(next.angle);
    shot = {
      pos: wrapPosition(next.pos.add(dir.scale(WEAPON.muzzle)), arena),
      vel: next.vel.add(dir.scale(WEAPON.bulletSpeed)),
    };
  }
  return {
    state: {
      pos: wrapPosition(next.pos, arena),
      vel: next.vel,
      angle: next.angle,
      cooldown,
      rapid: state.rapid,
    },
    shot,
  };
}

/**
 * Server reconciliation: start from the server's state of the ship (the snapshot that acknowledged
 * input `ack`), drop the inputs it has applied, and replay the rest in order. The result is where the
 * server will put the ship once those inputs arrive. Bullets are not fired again during the replay.
 */
export function reconcile(serverShip, pending, ack, dt, arena, step = integrate) {
  const remaining = pending.filter((p) => p.seq > ack);
  let state = shipState(serverShip);
  for (const p of remaining) state = predictStep(state, p.input, dt, arena, step).state;
  return { state, pending: remaining };
}
