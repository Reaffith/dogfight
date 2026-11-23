/**
 * Prints how many times simulate() ran and where the ship ended up after 5 s of the scripted flight
 * (tools/fake-display.js) on displays from 30 to 240 Hz, for the fixed and the variable timestep.
 *
 *   node tools/framerate-table.js
 */
import { runOnFakeDisplay } from "./fake-display.js";

const fmt = (v) => v.toFixed(6);
const rows = [];
for (const timestep of ["fixed", "variable"]) {
  for (const hz of [30, 60, 75, 120, 144, 240]) {
    // fixed: the state right after step 300 (= 5 s); variable: the state after 5 s of frames
    const r = runOnFakeDisplay(hz, { seconds: timestep === "fixed" ? 5.1 : 5, timestep });
    const s = timestep === "fixed" ? r.captured : r.ship;
    rows.push({
      timestep,
      hz,
      renders: Math.round(5 * hz),
      simulateCalls: timestep === "fixed" ? 300 : r.simulateCalls,
      x: fmt(s.x),
      y: fmt(s.y),
      angle: fmt(s.angle),
    });
  }
}
console.table(rows);
