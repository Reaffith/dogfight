/**
 * Drives createLoop with a fake clock and a fake requestAnimationFrame at a chosen refresh rate,
 * so the loop can be checked at 30/60/120/144/240 Hz without owning such displays.
 * Used by test/loop.test.js and tools/framerate-table.js.
 */
import { createLoop } from "../src/loop.js";
import { ARENA, wrap } from "../src/sim/arena.js";
import { createShip, integrate } from "../src/sim/ship.js";

/** Scripted input as a function of simulated time: thrust, then a right turn, then coast. */
export function scriptedControls(simTime) {
  return {
    turn: simTime >= 2 && simTime < 3 ? 1 : 0,
    thrust: simTime < 4,
    brake: false,
  };
}

/**
 * Runs the game simulation for `seconds` of wall time on a display of `hz`.
 * `captured` is the ship right after simulate call number `captureStep`.
 * `jitterMs` adds a deterministic ± jitter to every frame interval (a busy browser).
 */
export function runOnFakeDisplay(
  hz,
  { seconds = 5, timestep = "fixed", jitterMs = 0, captureStep = 300 } = {},
) {
  let now = 1000;
  let pending = null;
  let ship = createShip(ARENA.width / 2, ARENA.height / 2);
  let simTime = 0;
  let simulateCalls = 0;
  let renders = 0;
  let captured = null;
  const alphas = [];

  const loop = createLoop({
    timestep,
    clock: () => now,
    raf: (cb) => {
      pending = cb;
      return 1;
    },
    caf: () => {
      pending = null;
    },
    simulate(dt) {
      ship = wrap(integrate(ship, scriptedControls(simTime), dt), ARENA);
      simTime += dt;
      simulateCalls += 1;
      if (simulateCalls === captureStep) captured = { ...ship };
    },
    render(alpha) {
      renders += 1;
      alphas.push(alpha);
    },
  });

  loop.start();
  const frameMs = 1000 / hz;
  const end = now + seconds * 1000;
  let i = 0;
  while (now < end - 1e-9) {
    const jitter = jitterMs ? jitterMs * Math.sin(i * 12.9898) : 0;
    now += frameMs + jitter;
    i += 1;
    const cb = pending;
    pending = null;
    cb(now);
  }
  loop.stop();
  return { hz, simulateCalls, renders, simTime, ship, captured, alphas, stats: { ...loop.stats } };
}
