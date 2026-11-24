import { busyWait, createProbe, readFlags } from "./dev/experiments.js";
import { createInput, readControls } from "./input.js";
import { createLoop } from "./loop.js";
import { fitArena, setupCanvas } from "./render/canvas.js";
import {
  drawArena,
  drawEntities,
  drawFeed,
  drawFrameGraph,
  drawHelp,
  drawHud,
  drawScoreboard,
} from "./render/draw.js";
import { botControls } from "./sim/bot.js";
import { createGame } from "./sim/game.js";

const STEP = 1 / 60;
const flags = readFlags(location.search);
const probe = flags.probe ? createProbe() : null;

const canvas = document.getElementById("game");
const { ctx, view } = setupCanvas(canvas);
const input = createInput(window);
canvas.focus();

const world = createGame({ seed: flags.seed, sandbox: flags.sandbox });
const me = world.players.get("p1");
let paused = false;
let showHud = true;

// Kill feed: short messages built from world events.
const feed = [];
function say(text) {
  feed.push({ text, at: world.time });
  if (feed.length > 5) feed.shift();
}
function nameOf(id) {
  return world.players.get(id)?.name ?? "?";
}
function collectFeed(events) {
  for (const ev of events) {
    if (ev.type === "kill") {
      if (ev.killer) say(`${nameOf(ev.killer)} destroyed ${nameOf(ev.victim)}  +200`);
      else say(`${nameOf(ev.victim)} crashed into an asteroid`);
    } else if (ev.type === "pickup") {
      say(`${nameOf(ev.player)} picked up ${ev.effect}`);
    }
  }
}

// Frame-time ring buffer for the HUD strip.
const frameTimes = new Float32Array(120);
let frameHead = 0;
let frameCount = 0;

function simulate(dt) {
  if (input.justPressed("KeyP")) paused = !paused;
  if (input.justPressed("KeyH")) showHud = !showHud;
  const controls = readControls(input);
  input.endStep();

  if (paused) {
    for (const e of world) e.savePrevious(); // nothing moves, so nothing to interpolate
    return;
  }
  const inputs = new Map([[me.id, controls]]);
  for (const p of world.players.values()) if (p.bot) inputs.set(p.id, botControls(world, p.id));
  world.step(dt, inputs);
  collectFeed(world.events);
  probe?.onStep(dt, world.get(me.shipId), controls);
}

function render(alpha) {
  frameCount += 1;
  if (flags.jankMs && frameCount % flags.jankEvery === 0) busyWait(flags.jankMs); // Lab 1, experiment 1

  const now = performance.now();
  ctx.clearRect(0, 0, view.width, view.height);

  const fit = fitArena(view, world);
  ctx.save();
  ctx.translate(fit.offsetX, fit.offsetY);
  ctx.scale(fit.scale, fit.scale);
  ctx.beginPath();
  ctx.rect(0, 0, world.width, world.height);
  ctx.clip();
  drawArena(ctx, world);
  drawEntities(ctx, world, alpha, now);
  ctx.restore();

  if (showHud) {
    const extra = [`entities  ${world.size}  (pairs ${world.stats.pairs})`];
    if (paused) extra.push("PAUSED (P)");
    if (flags.jankMs) extra.push(`jank      ${flags.jankMs} ms every ${flags.jankEvery} frames`);
    drawHud(ctx, loop.stats, extra);
    drawScoreboard(ctx, view, world);
    drawFrameGraph(ctx, view, frameTimes, frameHead);
    drawFeed(
      ctx,
      view,
      feed
        .filter((f) => world.time - f.at < 4)
        .map((f) => ({ text: f.text, age: world.time - f.at })),
    );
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

if (flags.thisbug) {
  // Lab 2: the naive wiring, kept behind a flag to demonstrate the bug. `ship.fire` is passed as a
  // function value; the event system calls it with this = window, not the ship, and the first
  // `this.#cooldown` throws. The game itself never does this: firing is a control read by the step.
  const ship = world.get(me.shipId);
  window.addEventListener("keydown", ship.fire);
  window.addEventListener("error", (e) => say(`this bug: ${e.message}`));
}

if (probe) {
  probe.startTimerProbe();
  window.__dogfight = { loop, probe, flags, world, ship: () => world.get(me.shipId) };
}
