import { busyWait, createProbe, readFlags } from "./dev/experiments.js";
import { createInput, readControls } from "./input.js";
import { createLoop } from "./loop.js";
import { fitArena, setupCanvas } from "./render/canvas.js";
import { drawArena, drawFrameGraph, drawHelp, drawHud, drawShip } from "./render/draw.js";
import { interpolateShip } from "./render/interpolate.js";
import { ARENA, wrap } from "./sim/arena.js";
import { createShip, integrate, SHIP } from "./sim/ship.js";

const STEP = 1 / 60;
const flags = readFlags(location.search);
const probe = flags.probe ? createProbe() : null;

const canvas = document.getElementById("game");
const { ctx, view } = setupCanvas(canvas);
const input = createInput(window);
canvas.focus();

// Simulation state: the two latest states, blended by the renderer.
let prev = createShip(ARENA.width / 2, ARENA.height / 2);
let curr = prev;
let paused = false;
let showHud = true;

// Frame-time ring buffer for the HUD strip.
const frameTimes = new Float32Array(120);
let frameHead = 0;
let frameCount = 0;

function simulate(dt) {
  if (input.justPressed("KeyP")) paused = !paused;
  if (input.justPressed("KeyH")) showHud = !showHud;
  input.endStep();

  prev = curr;
  if (paused) return;
  const controls = readControls(input);
  curr = wrap(integrate(curr, controls, dt, SHIP), ARENA);
  probe?.onStep(dt, curr, controls);
}

function render(alpha) {
  frameCount += 1;
  if (flags.jankMs && frameCount % flags.jankEvery === 0) busyWait(flags.jankMs); // experiment 1

  const now = performance.now();
  ctx.clearRect(0, 0, view.width, view.height);

  const fit = fitArena(view, ARENA);
  ctx.save();
  ctx.translate(fit.offsetX, fit.offsetY);
  ctx.scale(fit.scale, fit.scale);
  ctx.beginPath();
  ctx.rect(0, 0, ARENA.width, ARENA.height);
  ctx.clip();
  drawArena(ctx, ARENA);
  drawShip(ctx, interpolateShip(prev, curr, alpha, ARENA), ARENA, SHIP.radius, now);
  ctx.restore();

  if (showHud) {
    const speed = Math.hypot(curr.vx, curr.vy);
    const extra = [`speed     ${speed.toFixed(0)} px/s`];
    if (paused) extra.push("PAUSED (P)");
    if (flags.jankMs) extra.push(`jank      ${flags.jankMs} ms every ${flags.jankEvery} frames`);
    drawHud(ctx, loop.stats, extra);
    drawFrameGraph(ctx, view, frameTimes, frameHead);
    drawHelp(ctx, view);
  }
}

function onFrame(info) {
  frameTimes[frameHead] = info.deltaMs;
  frameHead = (frameHead + 1) % frameTimes.length;
  probe?.onFrame(info);
}

const loop = createLoop({
  step: STEP,
  simulate,
  render,
  onFrame,
  scheduler: flags.scheduler,
  timestep: flags.timestep,
});
loop.start();

if (probe) {
  probe.startTimerProbe();
  window.__dogfight = { loop, probe, flags, ship: () => curr };
}
