/**
 * Runs the scripted match (tools/fake-display.js) for 5 s on displays from 30 to 240 Hz, with the
 * fixed and the variable timestep, and prints a digest of the whole world state after 5 s.
 * Identical digests = identical games.
 *
 *   node tools/framerate-table.js
 */
import { runOnFakeDisplay, snapshot } from "./fake-display.js";

/** FNV-1a over the JSON of the snapshot: a short fingerprint of the entire world. */
function digest(snap) {
  let h = 0x811c9dc5;
  for (const ch of JSON.stringify(snap)) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

const rows = [];
for (const timestep of ["fixed", "variable"]) {
  for (const hz of [30, 60, 75, 120, 144, 240]) {
    // fixed: the state right after step 300 (= 5 s); variable: the state after 5 s of frames
    const r = runOnFakeDisplay(hz, { seconds: timestep === "fixed" ? 5.1 : 5, timestep });
    const snap = timestep === "fixed" ? r.captured : snapshot(r.world);
    const me = snap.players.find((p) => p[0] === "p1");
    const bot = snap.players.find((p) => p[0] === "bot");
    rows.push({
      timestep,
      hz,
      renders: Math.round(5 * hz),
      simulateCalls: timestep === "fixed" ? 300 : r.simulateCalls,
      entities: snap.entities.length,
      score: `${me[1]} : ${bot[1]}`,
      digest: digest(snap),
    });
  }
}
console.table(rows);
