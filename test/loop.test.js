import assert from "node:assert/strict";
import { test } from "node:test";
import { createLoop } from "../src/loop.js";
import { runOnFakeDisplay, snapshot } from "../tools/fake-display.js";

const RATES = [30, 60, 75, 120, 144, 240];

test("fixed step: the same number of simulate calls on every refresh rate", () => {
  for (const hz of RATES) {
    const r = runOnFakeDisplay(hz, { seconds: 5 });
    // 5 s at 60 Hz = 300 steps; float accumulation may leave the last step one frame later
    assert.ok(r.simulateCalls === 300 || r.simulateCalls === 299, `${hz} Hz: ${r.simulateCalls}`);
    assert.equal(r.renders, Math.round(5 * hz), `${hz} Hz renders`);
  }
});

test("fixed step: identical world (ships, bot, asteroids, bullets, scores) after 300 steps at 30…240 Hz", () => {
  const reference = runOnFakeDisplay(60, { seconds: 5.2 }).captured;
  assert.ok(reference);
  for (const hz of RATES) {
    for (const jitterMs of [0, 3]) {
      const r = runOnFakeDisplay(hz, { seconds: 5.2, jitterMs });
      assert.deepEqual(r.captured, reference, `${hz} Hz, jitter ${jitterMs} ms`);
    }
  }
});

test("variable step: the trajectory depends on the refresh rate", () => {
  const a = runOnFakeDisplay(30, { seconds: 5, timestep: "variable" });
  const b = runOnFakeDisplay(144, { seconds: 5, timestep: "variable" });
  assert.notDeepEqual(snapshot(a.world), snapshot(b.world));
  assert.equal(a.simulateCalls, 150);
  assert.equal(b.simulateCalls, 720);
});

test("alpha is always in [0, 1)", () => {
  for (const hz of RATES) {
    const { alphas } = runOnFakeDisplay(hz, { seconds: 2, jitterMs: 4 });
    assert.ok(
      alphas.every((a) => a >= 0 && a < 1),
      `${hz} Hz`,
    );
  }
});

test("stats: steps/s ≈ 60 and frames/s ≈ refresh rate", () => {
  for (const hz of RATES) {
    const { stats } = runOnFakeDisplay(hz, { seconds: 3 });
    assert.ok(
      Math.abs(stats.stepsPerSecond - 60) < 1.5,
      `${hz} Hz steps/s ${stats.stepsPerSecond}`,
    );
    assert.ok(
      Math.abs(stats.framesPerSecond - hz) < 1.5,
      `${hz} Hz frames/s ${stats.framesPerSecond}`,
    );
  }
});

test("a long hitch is clamped to 0.25 s: at most 15 catch-up steps", () => {
  let now = 0;
  let pending = null;
  let steps = 0;
  const loop = createLoop({
    clock: () => now,
    raf: (cb) => {
      pending = cb;
      return 1;
    },
    caf: () => {},
    simulate: () => {
      steps += 1;
    },
    render: () => {},
  });
  loop.start();
  now += 5000; // tab was hidden for 5 s
  pending(now);
  assert.equal(steps, 15);
  loop.stop();
});
