import { botControls } from "@dogfight/shared/sim/bot.js";
import { createGame, DEFAULT_ARENA } from "@dogfight/shared/sim/game.js";
import { loadGameAssets } from "./assets/assets.js";
import { LoadError } from "./assets/loader.js";
import { attachSound, createSoundSystem } from "./audio/sound.js";
import { busyWait, createProbe, readFlags } from "./dev/experiments.js";
import { makeUrlTransform } from "./dev/faults.js";
import { createInput, readControls } from "./input.js";
import { Lobby } from "./lobby/lobby.js";
import { mountLobbyView } from "./lobby/lobby-view.js";
import { createLoop } from "./loop.js";
import { Connection } from "./net/connection.js";
import { NetGame } from "./net/net-game.js";
import { fitArena, setupCanvas } from "./render/canvas.js";
import {
  drawArena,
  drawEntities,
  drawFeed,
  drawFrameGraph,
  drawHelp,
  drawHud,
  drawPopups,
  drawScoreboard,
  HELP,
} from "./render/draw.js";
import { drawNetgraph } from "./render/netgraph.js";
import { drawLoading } from "./render/screens.js";
import { mountChatView } from "./ui/chat-view.js";
import { attachHud, recent } from "./ui/hud.js";

const STEP = 1 / 60;
const flags = readFlags(location.search);
const probe = flags.probe ? createProbe() : null;
const transformUrl = makeUrlTransform(flags);

const canvas = document.getElementById("game");
const overlay = document.getElementById("overlay");
const chatRoot = document.getElementById("chat");
const { ctx, view } = setupCanvas(canvas);
const input = createInput(window);
const sound = createSoundSystem();
canvas.focus();

/** Screens: loading → lobby → playing (Esc → lobby). Errors on loading show a Retry button. */
const app = {
  screen: "loading",
  load: { phase: "loading", done: 0, total: 0, items: [], elapsed: 0, message: "", started: 0 },
  assets: null,
  world: null,
  hud: null,
  match: null, // AbortController: aborting it removes every listener of the current match
  notice: "",
  boots: 0,
};

// ------------------------------------------------------------------ loading
function describe(err) {
  if (err?.name === "AbortError")
    return `Loading cancelled (${err.message}). Press Retry to start again.`;
  if (err instanceof LoadError) {
    const cause = err.cause;
    if (cause?.name === "TimeoutError") {
      return `Network timeout: ${err.item.url} did not answer in time (${err.item.attempts} attempts).`;
    }
    if (cause instanceof SyntaxError) return `Corrupt file: ${cause.message}.`;
    return `Could not load ${err.item.url}: ${cause?.message ?? err.message} (${err.item.attempts} attempts).`;
  }
  if (err?.name === "TimeoutError") return "Network timeout while loading the asset manifest.";
  return `Loading failed: ${err?.message ?? err}`;
}

async function boot() {
  app.boots += 1;
  app.screen = "loading";
  const controller = new AbortController();
  app.loadController = controller;
  const started = performance.now();
  app.load = { phase: "loading", done: 0, total: 0, items: [], elapsed: 0, message: "", started };
  if (flags.fault === "abort" && app.boots === 1) {
    setTimeout(
      () => controller.abort(new DOMException("?fault=abort, 400 ms in", "AbortError")),
      400,
    );
  }
  try {
    const result = await loadGameAssets({
      audioContext: sound.ctx,
      signal: controller.signal,
      transformUrl,
      sequential: flags.sequential,
      onProgress: (p) => {
        app.load.done = p.done;
        app.load.total = p.total;
        app.load.items = p.items;
      },
      onRetry: (item, info) => {
        app.load.message = `${item.url}: ${info.error.message} — retry #${info.attempt} in ${info.delay} ms`;
      },
    });
    app.load.elapsed = performance.now() - started;
    app.load.phase = "done";
    app.assets = result.store;
    sound.setBuffers(result.store.sounds);
    const missing = result.store.missing.map(
      (it) => `${it.url} (${it.error?.message ?? it.status})`,
    );
    app.notice = missing.length
      ? `Missing optional files, using fallbacks: ${missing.join(", ")}`
      : "";
    const report = {
      ms: result.ms,
      mode: flags.sequential ? "sequential" : "concurrent",
      items: result.items.map(({ id, status, ms, attempts }) => ({ id, status, ms, attempts })),
    };
    console.info(
      `[assets] ${result.items.length} files in ${Math.round(result.ms)} ms (${report.mode})`,
    );
    if (missing.length) console.warn(`[assets] ${app.notice}`);
    if (probe) probe.loadReport = report;
    if (flags.autostart)
      startMatch({ room: { id: "local", name: "Local", arena: "classic" }, name: "You" });
    else showLobby();
  } catch (err) {
    app.load.elapsed = performance.now() - started;
    const cancelled = controller.signal.aborted && !(controller.signal.reason instanceof LoadError);
    app.load.phase = cancelled ? "aborted" : "error";
    app.load.message = describe(err);
    console.error("[assets]", err);
    if (probe) probe.loadReport = { error: app.load.message, phase: app.load.phase };
    showRetry();
  }
}

function showRetry() {
  overlay.innerHTML = `<div class="panel retry"><button type="button">Retry</button></div>`;
  overlay.hidden = false;
  overlay.querySelector("button").addEventListener(
    "click",
    () => {
      overlay.hidden = true;
      overlay.replaceChildren();
      boot();
    },
    { once: true },
  );
}

// ------------------------------------------------------------------ lobby and match
function showLobby() {
  app.screen = "lobby";
  const query = flags.lobbyFault ? `?fault=${flags.lobbyFault}` : "";
  const lobby = new Lobby({ url: `/api/rooms${query}`, intervalMs: 3000, timeoutMs: 2500 });
  const lobbyView = mountLobbyView(overlay, lobby, { arenas: app.assets.arenas });
  app.lobby = lobby;
  lobby.addEventListener(
    "join",
    (e) => {
      lobbyView.destroy();
      sound.unlock(); // the Join click is a user gesture: the AudioContext may start now
      startMatch(e.detail);
    },
    { once: true },
  );
  lobby.start();
  if (probe) probe.lobby = lobby;
}

/**
 * ws:// or wss:// on the same host the page came from (Vite proxies /ws to the Node server in dev).
 * The query carries the codec and the latency injector's settings for this connection.
 */
function socketUrl() {
  const q = new URLSearchParams({ codec: flags.codec });
  for (const [k, v] of Object.entries(flags.netsim)) if (v) q.set(k, String(v));
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?${q}`;
}

/** Latency presets for key L (round trip ± jitter, % of inputs/snapshots lost). */
const NETSIM_PRESETS = [
  { lag: 0, jitter: 0, drop: 0 },
  { lag: 100, jitter: 0, drop: 0 },
  { lag: 100, jitter: 30, drop: 2 },
  { lag: 250, jitter: 50, drop: 5 },
];

/**
 * Joining a server room: one WebSocket for everything — roster and chat (Lab 4) and the game itself
 * (Lab 5): the server runs the match, NetGame predicts, reconciles and interpolates. The connection
 * reconnects on its own and re-sends `join` every time it opens.
 */
function connectToRoom(room, name, arena, signal) {
  const connection = new Connection(socketUrl());
  connection.addEventListener(
    "open",
    () => connection.send({ type: "join", room: room.id, name }),
    { signal },
  );
  connection.addEventListener(
    "fatal",
    (e) => leaveMatch(`Server refused: ${e.detail.reason || e.detail.code}`),
    {
      signal,
    },
  );
  signal.addEventListener("abort", () => {
    connection.send({ type: "leave" });
    connection.close();
  });
  app.chat = mountChatView(chatRoot, connection, { room, me: name });
  signal.addEventListener("abort", () => app.chat.destroy());
  const game = new NetGame(connection, {
    arena,
    codec: flags.codec,
    interpDelayTicks: flags.delay,
    predict: flags.predict,
    reconcile: flags.reconcile,
    interpolate: flags.interp,
    nondeterministic: flags.nondet,
  }).attach(signal);
  game.netsim = { ...flags.netsim };
  connection.connect();
  app.connection = connection;
  if (probe) probe.connection = connection;
  return game;
}

function startMatch({ room, name }) {
  const arena = app.assets?.arenas.get(room.arena) ?? DEFAULT_ARENA;
  app.match?.abort();
  app.match = new AbortController();
  const { signal } = app.match;
  // a server room: the server simulates, the client predicts and interpolates (Lab 5);
  // "local" is the offline match against the bot from Labs 1–3
  const net = room.id !== "local" ? connectToRoom(room, name, arena, signal) : null;
  const world = net ?? createGame({ seed: flags.seed, sandbox: flags.sandbox, arena });
  if (!net) world.players.get("p1").name = name;
  app.net = net;
  attachSound(world, sound, { signal });
  app.hud = attachHud(world, { signal });
  app.world = world;
  app.room = room;
  app.lobby = null;
  app.matchStartedAt = performance.now();
  app.screen = "playing";
  if (flags.thisbug && !net) {
    // Lab 2: the naive wiring, kept behind a flag to demonstrate the bug. `ship.fire` is passed as a
    // function value; the event system calls it with this = window, not the ship, and the first
    // `this.#cooldown` throws. The game itself never does this: firing is a control read by the step.
    const ship = world.get(world.players.get("p1").shipId);
    window.addEventListener("keydown", ship.fire, { signal });
    window.addEventListener(
      "error",
      (e) => app.hud.feed.push({ text: `this bug: ${e.message}`, at: world.time }),
      {
        signal,
      },
    );
  }
}

function leaveMatch(reason = null) {
  app.match?.abort(); // sound, HUD, chat and the connection go away with it
  app.world = null;
  app.net = null;
  app.hud = null;
  app.chat = null;
  app.connection = null;
  showLobby();
  if (reason) app.lobby.dispatchEvent(new CustomEvent("error", { detail: new Error(reason) }));
}

// UI keys (not game controls): Esc cancels loading / leaves the match, M mutes. Any key or click
// also unlocks audio — browsers require a user gesture before an AudioContext may start.
window.addEventListener("keydown", (e) => {
  sound.unlock();
  if (e.code === "Escape") {
    if (app.screen === "loading" && app.load.phase === "loading") {
      app.loadController.abort(new DOMException("Esc pressed", "AbortError"));
    } else if (app.screen === "playing" && !flags.autostart) leaveMatch();
  }
  if (e.code === "KeyM" && app.screen === "playing") sound.toggleMute();
  if (app.net && app.screen === "playing" && !e.repeat) netKey(e.code);
  if (e.code === "Enter" && app.screen === "playing" && app.chat) {
    e.preventDefault();
    app.chat.focus();
  }
});
window.addEventListener("pointerdown", () => sound.unlock());

/** Lab 5 netcode switches, live (also shown in the netgraph). */
function netKey(code) {
  const game = app.net;
  const s = game.settings;
  if (code === "Digit1") s.predict = !s.predict;
  else if (code === "Digit2") s.reconcile = !s.reconcile;
  else if (code === "Digit3") s.interpolate = !s.interpolate;
  else if (code === "BracketLeft") s.interpDelayTicks = Math.max(0, s.interpDelayTicks - 1);
  else if (code === "BracketRight") s.interpDelayTicks = Math.min(15, s.interpDelayTicks + 1);
  else if (code === "KeyN") showNet = !showNet;
  else if (code === "KeyL") {
    const n = game.netsim;
    const i = NETSIM_PRESETS.findIndex(
      (p) => p.lag === n.lag && p.jitter === n.jitter && p.drop === n.drop,
    );
    game.setNetsim(NETSIM_PRESETS[(i + 1) % NETSIM_PRESETS.length]);
  }
}
// Polling an invisible lobby is wasted requests: pause it while the tab is hidden.
document.addEventListener("visibilitychange", () => {
  if (app.screen !== "lobby" || !app.lobby) return;
  if (document.hidden) app.lobby.stop();
  else app.lobby.start();
});

// ------------------------------------------------------------------ loop
const frameTimes = new Float32Array(120);
let frameHead = 0;
let frameCount = 0;
let paused = false;
let showHud = true;
let showNet = true;

function simulate(dt) {
  if (input.justPressed("KeyP") && !app.net) paused = !paused; // a server match cannot be paused
  if (input.justPressed("KeyH")) showHud = !showHud;
  const controls = readControls(input);
  input.endStep();
  const world = app.world;
  if (app.screen !== "playing" || !world) return;
  if (app.net) {
    app.net.update(dt, controls); // inputs to the server and prediction, 30 times a second
    return;
  }
  if (paused) {
    for (const e of world) e.savePrevious(); // nothing moves, so nothing to interpolate
    return;
  }
  const inputs = new Map([["p1", controls]]);
  for (const p of world.players.values()) if (p.bot) inputs.set(p.id, botControls(world, p.id));
  world.step(dt, inputs);
  probe?.onStep(dt, world.get(world.players.get("p1").shipId), controls);
}

/** Arena background with the world transform applied; the caller must ctx.restore(). */
function drawBackdrop(arena) {
  const fit = fitArena(view, arena);
  ctx.save();
  ctx.translate(fit.offsetX, fit.offsetY);
  ctx.scale(fit.scale, fit.scale);
  ctx.beginPath();
  ctx.rect(0, 0, arena.width, arena.height);
  ctx.clip();
  drawArena(ctx, arena);
}

function render(alpha) {
  frameCount += 1;
  if (flags.jankMs && frameCount % flags.jankEvery === 0) busyWait(flags.jankMs); // Lab 1, experiment 1
  const now = performance.now();
  ctx.clearRect(0, 0, view.width, view.height);

  if (app.screen === "loading") {
    if (app.load.phase === "loading") app.load.elapsed = now - app.load.started;
    const bottom = drawLoading(ctx, view, app.load, now);
    overlay.style.setProperty("--retry-top", `${Math.round(bottom + 8)}px`);
    return;
  }
  const world = app.world;
  if (app.screen === "lobby" || !world) {
    drawBackdrop(DEFAULT_ARENA);
    ctx.restore();
    return;
  }

  app.net?.frame(now); // interpolated remote entities + predicted local ship, for this frame
  drawBackdrop(world);
  drawEntities(ctx, world, alpha, now, app.assets?.sprites);
  drawPopups(ctx, recent(app.hud.popups, world.time, 1.2));
  ctx.restore();

  if (showHud) {
    const extra = [
      app.net
        ? `entities  ${world.size}  (server room: ${app.room.name})`
        : `entities  ${world.size}  (pairs ${world.stats.pairs})`,
      `sound     ${sound.muted ? "muted" : sound.state}`,
    ];
    if (paused) extra.push("PAUSED (P)");
    if (flags.jankMs) extra.push(`jank      ${flags.jankMs} ms every ${flags.jankEvery} frames`);
    drawHud(ctx, loop.stats, extra);
    drawScoreboard(ctx, view, world);
    drawFrameGraph(ctx, view, frameTimes, frameHead);
    if (app.net && showNet) drawNetgraph(ctx, view, app.net);
    const feed = recent(app.hud.feed, world.time, 4);
    if (app.notice && now - app.matchStartedAt < 8000)
      feed.unshift({ text: `⚠ ${app.notice}`, age: 0 });
    drawFeed(ctx, view, feed);
    drawHelp(ctx, view, app.net ? HELP.online : HELP.offline);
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
  window.__dogfight = {
    loop,
    probe,
    flags,
    app,
    sound,
    get world() {
      return app.world;
    },
    get net() {
      return app.net;
    },
    ship: () => app.world?.get(app.world.players.get("p1").shipId),
  };
}

boot();
