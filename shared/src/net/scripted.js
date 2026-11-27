import { ARENAS } from "../sim/arenas.js";
import { createArena } from "../sim/game.js";
import { addPlayer, spawnShipFor } from "../sim/players.js";

/**
 * A reproducible match for determinism checks: the Classic arena, two players, and inputs that are a
 * pure function of the tick (turning, thrusting, firing in a fixed pattern). Runs the same in Node
 * and in a browser: nothing here touches a clock or Math.random.
 */
export function scriptedInputs(tick) {
  return new Map([
    [
      "a",
      {
        turn: [-1, 0, 1, 0][(tick >> 5) & 3],
        thrust: tick % 90 < 60,
        brake: false,
        fire: tick % 7 === 0,
        seq: tick,
      },
    ],
    [
      "b",
      {
        turn: [1, 1, 0, -1][(tick >> 4) & 3],
        thrust: tick % 50 < 35,
        brake: tick % 200 > 190,
        fire: tick % 5 === 0,
        seq: tick,
      },
    ],
  ]);
}

export function runScriptedMatch({ seed = 2026, ticks = 1000, step = null, dt = 1 / 30 } = {}) {
  const world = createArena({ seed, arena: ARENAS.classic });
  addPlayer(world, { id: "a", name: "A" });
  addPlayer(world, { id: "b", name: "B" });
  spawnShipFor(world, "a");
  spawnShipFor(world, "b");
  for (let t = 1; t <= ticks; t++) {
    step?.(world, t);
    world.step(dt, scriptedInputs(t));
  }
  return world;
}
