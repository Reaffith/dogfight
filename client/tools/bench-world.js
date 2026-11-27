/**
 * How long World.step takes with N drifting asteroids and the naive O(n²) collision pass.
 * A baseline for Lab 7 (profiling, spatial hash).
 *
 *   node tools/bench-world.js
 */
import { Asteroid } from "@dogfight/shared/sim/asteroid.js";
import { range } from "@dogfight/shared/sim/random.js";
import { World } from "@dogfight/shared/sim/world.js";

const rows = [];
for (const n of [100, 500, 1000, 2000, 5000]) {
  const world = new World({ seed: 1 });
  for (let i = 0; i < n; i++) {
    world.spawn(
      new Asteroid({
        x: range(world.random, 0, world.width),
        y: range(world.random, 0, world.height),
        vx: range(world.random, -50, 50),
        vy: range(world.random, -50, 50),
        size: "small",
      }),
    );
  }
  for (let i = 0; i < 10; i++) world.step(1 / 60); // warm-up (JIT)
  const steps = n >= 2000 ? 20 : 60;
  const t0 = performance.now();
  for (let i = 0; i < steps; i++) world.step(1 / 60);
  const ms = (performance.now() - t0) / steps;
  rows.push({
    entities: n,
    pairChecks: (n * (n - 1)) / 2,
    "step, ms": ms.toFixed(2),
    "fits 16.7 ms": ms < 16.7 ? "yes" : "no",
  });
}
console.table(rows);
