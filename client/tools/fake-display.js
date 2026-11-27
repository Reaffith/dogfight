/**
 * Drives createLoop with a fake clock and a fake requestAnimationFrame at a chosen refresh rate,
 * so the loop can be checked at 30/60/120/144/240 Hz without owning such displays.
 * Since Lab 2 it runs the whole game (you, the bot, asteroids, pickups), not just one ship.
 * Used by test/loop.test.js and tools/framerate-table.js.
 */

import { botControls } from "@dogfight/shared/sim/bot.js";
import { createGame } from "@dogfight/shared/sim/game.js";
import { createLoop } from "../src/loop.js";

/** Scripted input as a function of simulated time: thrust, then a right turn, then coast and shoot. */
export function scriptedControls(simTime) {
  return {
    turn: simTime >= 2 && simTime < 3 ? 1 : 0,
    thrust: simTime < 4,
    brake: false,
    fire: simTime >= 1,
  };
}

/** Everything that matters about the world, without entity ids (ids differ between World instances). */
export function snapshot(world) {
  return {
    entities: [...world].map((e) => [e.kind, e.pos.x, e.pos.y, e.vel.x, e.vel.y, e.angle]),
    players: [...world.players.values()].map((p) => [p.id, p.score, p.kills, p.deaths]),
  };
}

/**
 * Runs the game for `seconds` of wall time on a display of `hz`.
 * `captured` is the world snapshot right after step number `captureStep`.
 * `jitterMs` adds a deterministic ± jitter to every frame interval (a busy browser).
 */
export function runOnFakeDisplay(
  hz,
  {
    seconds = 5,
    timestep = "fixed",
    jitterMs = 0,
    captureStep = 300,
    sandbox = false,
    seed = 7,
  } = {},
) {
  let now = 1000;
  let pending = null;
  const world = createGame({ seed, sandbox });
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
      const inputs = new Map([["p1", scriptedControls(world.time)]]);
      if (world.players.has("bot")) inputs.set("bot", botControls(world, "bot"));
      world.step(dt, inputs);
      simulateCalls += 1;
      if (simulateCalls === captureStep) captured = snapshot(world);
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
  const ship = world.get(world.players.get("p1").shipId);
  return { hz, world, ship, simulateCalls, renders, captured, alphas, stats: { ...loop.stats } };
}
