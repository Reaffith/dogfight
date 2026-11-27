/**
 * Lab 5 "Prove it to yourself", recorded:   node shared/tools/lab5-experiments.js → docs/lab-05/experiments.json
 * 1. endianness: setFloat32(0, 1.5, littleEndian) both ways
 * 2. a Uint16Array over [1, 0, 0, 1] uses the CPU's byte order
 * 3. 8 ships as JSON vs a DataView layout (the notes' example)
 * 4. setInterval(1000/30) vs setTimeout against an absolute target, 5 s each, idle and with 12 ms of
 *    work per tick: interval jitter and accumulated drift
 * 5. determinism: the scripted match (1000 ticks) twice; then with one Math.random() per step
 * The browser half of 5 is client/tools/determinism-browser.js.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { endianness } from "node:os";
import { worldHash } from "../src/net/hash.js";
import { runScriptedMatch } from "../src/net/scripted.js";

const OUT = new URL("../../docs/lab-05/", import.meta.url);
const r = { node: process.version, cpu: endianness() };

// 1
const b = new ArrayBuffer(8);
const v = new DataView(b);
v.setFloat32(0, 1.5, true);
const le = [...new Uint8Array(b, 0, 4)];
v.setFloat32(0, 1.5, false);
r.endianness = { littleEndian: le, bigEndian: [...new Uint8Array(b, 0, 4)] };

// 2
r.typedArray = [...new Uint16Array(new Uint8Array([1, 0, 0, 1]).buffer)];

// 3
const ships = Array.from({ length: 8 }, (_, i) => ({ id: i, x: 100.5, y: 200.25, angle: 1.23 }));
const json = JSON.stringify(ships);
const buf = new ArrayBuffer(8 * 14);
const d = new DataView(buf);
ships.forEach((s, i) => {
  const o = i * 14;
  d.setUint16(o, s.id, true);
  d.setFloat32(o + 2, s.x, true);
  d.setFloat32(o + 6, s.y, true);
  d.setFloat32(o + 10, s.angle, true);
});
r.jsonVsBinary = { json: new TextEncoder().encode(json).byteLength, binary: buf.byteLength };

// 4
const busy = (ms) => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};
function summarize(times, start, period) {
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  const sd = Math.sqrt(gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length);
  const drift = times.at(-1) - (start + times.length * period); // late (+) vs the ideal schedule
  return {
    ticks: times.length,
    meanMs: +mean.toFixed(3),
    sdMs: +sd.toFixed(3),
    minMs: +Math.min(...gaps).toFixed(2),
    maxMs: +Math.max(...gaps).toFixed(2),
    driftMs: +drift.toFixed(1),
  };
}
const period = 1000 / 30;
function viaInterval(seconds, work) {
  return new Promise((resolve) => {
    const times = [];
    const start = performance.now();
    const id = setInterval(() => {
      times.push(performance.now());
      busy(work);
      if (times.length >= seconds * 30) {
        clearInterval(id);
        resolve(summarize(times, start, period));
      }
    }, period);
  });
}
function viaTarget(seconds, work) {
  return new Promise((resolve) => {
    const times = [];
    const start = performance.now();
    let next = start + period;
    const tick = () => {
      times.push(performance.now());
      busy(work);
      next += period;
      if (times.length >= seconds * 30) return resolve(summarize(times, start, period));
      setTimeout(tick, Math.max(0, next - performance.now()));
    };
    setTimeout(tick, period);
  });
}
r.timers = {
  setInterval: await viaInterval(5, 0),
  absoluteTarget: await viaTarget(5, 0),
  setIntervalWork12ms: await viaInterval(5, 12),
  absoluteTargetWork12ms: await viaTarget(5, 12),
};

// 5
const once = () => worldHash(runScriptedMatch({ ticks: 1000 }));
const noisy = () =>
  worldHash(
    runScriptedMatch({
      ticks: 1000,
      step: (world) => {
        const ship = world.get(world.players.get("a").shipId);
        if (ship) ship.vel = ship.vel.scale(1 + (Math.random() - 0.5) * 1e-9);
      },
    }),
  );
r.determinism = { run1: once(), run2: once(), withMathRandom1: noisy(), withMathRandom2: noisy() };

mkdirSync(OUT, { recursive: true });
writeFileSync(new URL("experiments.json", OUT), `${JSON.stringify(r, null, 1)}\n`);
console.log(JSON.stringify(r, null, 1));
