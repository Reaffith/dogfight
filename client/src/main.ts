// first: configures zod before any schema in shared/ is built (see the file)
import "./setup.ts";
import { asPlayerId, type PlayerId, type Slot } from "@dogfight/shared/ids.ts";
import { CLOSE } from "@dogfight/shared/protocol/constants.ts";
import type { RoomInfo } from "@dogfight/shared/protocol/protocol.ts";
import type { ArenaDef } from "@dogfight/shared/sim/arenas.ts";
import { botControls } from "@dogfight/shared/sim/bot.ts";
import type { Controls } from "@dogfight/shared/sim/controls.ts";
import { createGame, DEFAULT_ARENA, LOCAL_PLAYER } from "@dogfight/shared/sim/game.ts";
import { addPlayer, spawnShipFor } from "@dogfight/shared/sim/players.ts";
import type { World } from "@dogfight/shared/sim/world.ts";
import { type AssetStore, loadGameAssets } from "./assets/assets.ts";
import { errorName, LoadError, messageOf } from "./assets/loader.ts";
import { attachSound, createSoundSystem } from "./audio/sound.ts";
import { BUILD } from "./build.ts";
import { busyWait, createProbe, readFlags } from "./dev/experiments.ts";
import { makeUrlTransform } from "./dev/faults.ts";
import { enableMarks, span } from "./dev/marks.ts";
import { createInput, readControls } from "./input.ts";
import { Lobby } from "./lobby/lobby.ts";
import { mountLobbyView } from "./lobby/lobby-view.ts";
import { createLoop, type FrameInfo } from "./loop.ts";
import { Connection } from "./net/connection.ts";
import { NetGame, type NetsimView } from "./net/net-game.ts";
import { fitArena, setupCanvas } from "./render/canvas.ts";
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
} from "./render/draw.ts";
import { drawNetgraph } from "./render/netgraph.ts";
import { drawLoading, type LoadState } from "./render/screens.ts";
import { type ChatView, mountChatView } from "./ui/chat-view.ts";
import { attachHud, type Hud, recent } from "./ui/hud.ts";
import type { Drawable, WorldView } from "./view.ts";

declare global {
  interface Window {
    /** With ?probe: what the measurement scripts (client/tools) read. */
    __dogfight?: unknown;
  }
}

const STEP = 1 / 60;
const flags = readFlags(location.search);
enableMarks(flags.marks);
const probe = flags.probe ? createProbe() : null;
const transformUrl = makeUrlTransform(flags);

/** The page must have these; a missing one is a broken build, reported at once (Lab 6: getElementById can return null). */
function byId<T extends HTMLElement>(id: string, type: { new (): T; prototype: T }): T {
  const found = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`index.html: no #${id}`);
  return found;
}
const canvas = byId("game", HTMLCanvasElement);
const overlay = byId("overlay", HTMLDivElement);
const chatRoot = byId("chat", HTMLDivElement);
const { ctx, view } = setupCanvas(canvas);
const input = createInput(window);
const sound = createSoundSystem();
canvas.focus();

type Screen = "loading" | "lobby" | "playing";
/** The world being played: the offline World (players named by id) or a server room (by slot). */
type AnyWorld = WorldView<PlayerId> | WorldView<Slot>;

interface App {
  screen: Screen;
  load: LoadState;
  loadController: AbortController | null;
  assets: AssetStore | null;
  world: (AnyWorld & Drawable) | null;
  /** The offline simulation, when the match is local. */
  local: World | null;
  net: NetGame | null;
  hud: Hud | null;
  /** Aborting it removes every listener of the current match. */
  match: AbortController | null;
  lobby: Lobby | null;
  chat: ChatView | null;
  connection: Connection | null;
  room: Pick<RoomInfo, "id" | "name" | "arena"> | null;
  matchStartedAt: number;
  notice: string;
  boots: number;
  /** Lab 8: the server's build, from /health (null until it answered). */
  server: { version: string; commit: string } | null;
}

/** Screens: loading → lobby → playing (Esc → lobby). Errors on loading show a Retry button. */
const app: App = {
  screen: "loading",
  load: { phase: "loading", done: 0, total: 0, items: [], elapsed: 0, message: "", started: 0 },
  loadController: null,
  assets: null,
  world: null,
  local: null,
  net: null,
  hud: null,
  match: null,
  lobby: null,
  chat: null,
  connection: null,
  room: null,
  matchStartedAt: 0,
  notice: "",
  boots: 0,
  server: null,
};

/** Lab 8: the server's version stamp, for the HUD. Best effort: the game works without it. */
async function fetchServerBuild(): Promise<void> {
  try {
    const res = await fetch("/health", { cache: "no-store" });
    if (!res.ok) return;
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "version" in body && "commit" in body) {
      app.server = { version: String(body.version), commit: String(body.commit) };
    }
  } catch {
    // offline, or the dev server without the Node server: no stamp
  }
}

/** After this many failed reconnects in a row the player is taken back to the lobby (Lab 8). */
const MAX_REJOIN_ATTEMPTS = 3;

// ------------------------------------------------------------------ loading
function describe(err: unknown): string {
  if (errorName(err) === "AbortError")
    return `Loading cancelled (${messageOf(err)}). Press Retry to start again.`;
  if (err instanceof LoadError) {
    const cause = err.cause;
    if (errorName(cause) === "TimeoutError") {
      return `Network timeout: ${err.item.url} did not answer in time (${err.item.attempts} attempts).`;
    }
    if (cause instanceof SyntaxError) return `Corrupt file: ${cause.message}.`;
    return `Could not load ${err.item.url}: ${cause instanceof Error ? cause.message : err.message} (${err.item.attempts} attempts).`;
  }
  if (errorName(err) === "TimeoutError") return "Network timeout while loading the asset manifest.";
  return `Loading failed: ${messageOf(err)}`;
}

async function boot(): Promise<void> {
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
        app.load.message = `${item.url}: ${messageOf(info.error)} — retry #${info.attempt} in ${info.delay} ms`;
      },
    });
    app.load.elapsed = performance.now() - started;
    app.load.phase = "done";
    app.assets = result.store;
    sound.setBuffers(result.store.sounds);
    const missing = result.store.missing.map(
      (it) => `${it.url} (${it.error ? messageOf(it.error) : it.status})`,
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
    const reason: unknown = controller.signal.reason;
    const cancelled = controller.signal.aborted && !(reason instanceof LoadError);
    app.load.phase = cancelled ? "aborted" : "error";
    app.load.message = describe(err);
    console.error("[assets]", err);
    if (probe) probe.loadReport = { error: app.load.message, phase: app.load.phase };
    showRetry();
  }
}

function showRetry(): void {
  overlay.innerHTML = `<div class="panel retry"><button type="button">Retry</button></div>`;
  overlay.hidden = false;
  overlay.querySelector("button")?.addEventListener(
    "click",
    () => {
      overlay.hidden = true;
      overlay.replaceChildren();
      void boot();
    },
    { once: true },
  );
}

// ------------------------------------------------------------------ lobby and match
function showLobby(notice: string | null = null): Lobby {
  app.screen = "lobby";
  const query = flags.lobbyFault ? `?fault=${flags.lobbyFault}` : "";
  const lobby = new Lobby({ url: `/api/rooms${query}`, intervalMs: 3000, timeoutMs: 2500 });
  const lobbyView = mountLobbyView(overlay, lobby, {
    arenas: app.assets?.arenas,
    notice,
    footer: `${BUILD.version} · ${BUILD.commit}`,
  });
  app.lobby = lobby;
  lobby.on(
    "join",
    (join) => {
      lobbyView.destroy();
      void sound.unlock(); // the Join click is a user gesture: the AudioContext may start now
      startMatch(join);
    },
    { once: true },
  );
  lobby.start();
  if (probe) probe.lobby = lobby;
  return lobby;
}

/**
 * ws:// or wss:// on the same host the page came from (Vite proxies /ws to the Node server in dev).
 * The query carries the codec and the latency injector's settings for this connection.
 */
function socketUrl(): string {
  const q = new URLSearchParams({ codec: flags.codec });
  for (const [k, v] of Object.entries(flags.netsim)) if (v) q.set(k, String(v));
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?${q}`;
}

/** Latency presets for key L (round trip ± jitter, % of inputs/snapshots lost). */
const NETSIM_PRESETS: readonly NetsimView[] = [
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
function connectToRoom(
  room: Pick<RoomInfo, "id" | "name">,
  name: string,
  arena: ArenaDef,
  signal: AbortSignal,
): NetGame {
  const connection = new Connection(socketUrl());
  connection.on("open", () => connection.send({ type: "join", room: room.id, name }), { signal });
  connection.on("fatal", (e) => leaveMatch(`Server refused: ${e.reason || e.code}`), { signal });
  // Lab 8: a deploy or a restart. The server says so ("shutdown", then close 1001) and the player
  // goes back to the lobby, which keeps polling and shows the rooms again once the new server is up.
  // A server that just died (no message, close 1006) gets a few quick reconnects first: a blip of
  // the network should not end the match.
  const restarting = "The server is restarting. The rooms will be back in a few seconds.";
  connection.on("shutdown", () => leaveMatch(restarting), { signal });
  connection.on(
    "close",
    (e) => {
      if (e.code === CLOSE.GOING_AWAY) leaveMatch(restarting);
    },
    { signal },
  );
  connection.on(
    "retry",
    ({ attempt }) => {
      if (attempt > MAX_REJOIN_ATTEMPTS)
        leaveMatch("Lost the connection to the server. The rooms will be back when it is.");
    },
    { signal },
  );
  signal.addEventListener("abort", () => {
    connection.send({ type: "leave" });
    connection.close();
  });
  app.chat = mountChatView(chatRoot, connection, { room, me: name });
  const chat = app.chat;
  signal.addEventListener("abort", () => chat.destroy());
  const game = new NetGame(connection, {
    arena,
    codec: flags.codec,
    interpDelayTicks: flags.delay,
    predict: flags.predict,
    reconcile: flags.reconcile,
    interpolate: flags.interp,
    nondeterministic: flags.nondet,
    decodeInWorker: flags.worker === "decode",
  }).attach(signal);
  game.netsim = { ...flags.netsim };
  connection.connect();
  app.connection = connection;
  if (probe) probe.connection = connection;
  return game;
}

function startMatch({
  room,
  name,
}: {
  room: Pick<RoomInfo, "id" | "name" | "arena">;
  name: string;
}): void {
  const arena = app.assets?.arenas.get(room.arena) ?? DEFAULT_ARENA;
  app.match?.abort();
  const match = new AbortController();
  app.match = match;
  const { signal } = match;
  // a server room: the server simulates, the client predicts and interpolates (Lab 5);
  // "local" is the offline match against the bot from Labs 1–3.
  // Lab 6: two branches instead of `const world = net ?? createGame(...)`: the HUD and the sound
  // system are generic over how events name players, and each branch knows which one it is.
  if (room.id !== "local") {
    const net = connectToRoom(room, name, arena, signal);
    attachSound(net, sound, { signal, isMe: net.isMe });
    app.hud = attachHud(net, { signal, isMe: net.isMe });
    app.world = net;
    app.net = net;
    app.local = null;
  } else {
    const world = createGame({ seed: flags.seed, sandbox: flags.sandbox, arena });
    for (let i = 2; i <= flags.bots && !flags.sandbox; i++) {
      const id = asPlayerId(`bot${i}`);
      addPlayer(world, { id, name: `Bot ${i}`, bot: true });
      spawnShipFor(world, id);
    }
    const me = world.players.get(LOCAL_PLAYER);
    if (me) me.name = name;
    const isMe = (p: PlayerId | null) => p === LOCAL_PLAYER;
    attachSound(world, sound, { signal, isMe });
    app.hud = attachHud(world, { signal, isMe });
    app.world = world;
    app.local = world;
    app.net = null;
  }
  app.room = room;
  app.lobby = null;
  app.matchStartedAt = performance.now();
  app.screen = "playing";
  const local = app.local;
  if (flags.thisbug && local) {
    // Lab 2: the naive wiring, kept behind a flag to demonstrate the bug. `ship.fire` is passed as a
    // function value; the event system calls it with this = window, not the ship, and the first
    // `this.#cooldown` throws. The game itself never does this: firing is a control read by the step.
    // (TypeScript lets this through: a method is a function value, and `this` isn't part of its
    // type unless the method declares it — the one bug of the course types did not catch.)
    const ship = local.get(local.players.get(LOCAL_PLAYER)?.shipId);
    if (ship?.kind === "ship") window.addEventListener("keydown", ship.fire, { signal });
    const hud = app.hud;
    window.addEventListener(
      "error",
      (e) => hud.feed.push({ text: `this bug: ${e.message}`, at: local.time }),
      { signal },
    );
  }
}

function leaveMatch(reason: string | null = null): void {
  app.match?.abort(); // sound, HUD, chat and the connection go away with it
  app.world = null;
  app.net = null;
  app.hud = null;
  app.chat = null;
  app.connection = null;
  showLobby(reason);
}

// UI keys (not game controls): Esc cancels loading / leaves the match, M mutes. Any key or click
// also unlocks audio — browsers require a user gesture before an AudioContext may start.
window.addEventListener("keydown", (e) => {
  void sound.unlock();
  if (e.code === "Escape") {
    if (app.screen === "loading" && app.load.phase === "loading") {
      app.loadController?.abort(new DOMException("Esc pressed", "AbortError"));
    } else if (app.screen === "playing" && !flags.autostart) leaveMatch();
  }
  if (e.code === "KeyM" && app.screen === "playing") sound.toggleMute();
  if (app.net && app.screen === "playing" && !e.repeat) netKey(app.net, e.code);
  if (e.code === "Enter" && app.screen === "playing" && app.chat) {
    e.preventDefault();
    app.chat.focus();
  }
});
window.addEventListener("pointerdown", () => void sound.unlock());

/** Lab 5 netcode switches, live (also shown in the netgraph). */
function netKey(game: NetGame, code: string): void {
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
    const next = NETSIM_PRESETS[(i + 1) % NETSIM_PRESETS.length];
    if (next) game.setNetsim(next);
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

function simulate(dt: number): void {
  if (input.justPressed("KeyP") && !app.net) paused = !paused; // a server match cannot be paused
  if (input.justPressed("KeyH")) showHud = !showHud;
  const controls = readControls(input);
  input.endStep();
  if (app.screen !== "playing") return;
  const net = app.net;
  if (net) {
    span("simulate", () => net.update(dt, controls)); // inputs to the server and prediction, 30 times a second
    return;
  }
  const world = app.local;
  if (!world) return;
  if (paused) {
    for (const e of world) e.savePrevious(); // nothing moves, so nothing to interpolate
    return;
  }
  const inputs = new Map<PlayerId, Controls>([[LOCAL_PLAYER, controls]]);
  for (const p of world.players.values()) if (p.bot) inputs.set(p.id, botControls(world, p.id));
  span("simulate", () => world.step(dt, inputs));
  probe?.onStep(dt, world.get(world.players.get(LOCAL_PLAYER)?.shipId), controls);
}

/** Arena background with the world transform applied; the caller must ctx.restore(). */
function drawBackdrop(arena: { readonly width: number; readonly height: number }): void {
  const fit = fitArena(view, arena);
  ctx.save();
  ctx.translate(fit.offsetX, fit.offsetY);
  ctx.scale(fit.scale, fit.scale);
  ctx.beginPath();
  ctx.rect(0, 0, arena.width, arena.height);
  ctx.clip();
  drawArena(ctx, arena, fit.scale * view.dpr);
}

function renderFrame(alpha: number): void {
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
  const hud = app.hud;
  if (app.screen === "lobby" || !world || !hud) {
    drawBackdrop(DEFAULT_ARENA);
    ctx.restore();
    return;
  }

  app.net?.frame(now); // interpolated remote entities + predicted local ship, for this frame
  drawBackdrop(world);
  drawEntities(ctx, world, alpha, now, app.assets?.sprites);
  drawPopups(ctx, recent(hud.popups, world.time, 1.2));
  ctx.restore();

  if (showHud) {
    drawHud(ctx, loop.stats, () => {
      const extra = [
        app.net
          ? `entities  ${world.size}  (server room: ${app.room?.name ?? "?"})`
          : `entities  ${world.size}  (pairs ${app.local?.stats.pairs ?? 0})`,
        `sound     ${sound.muted ? "muted" : sound.state}`,
        `build     ${BUILD.version} · ${BUILD.commit}${app.server ? `  (server ${app.server.version} · ${app.server.commit})` : ""}`,
      ];
      if (paused) extra.push("PAUSED (P)");
      if (flags.jankMs) extra.push(`jank      ${flags.jankMs} ms every ${flags.jankEvery} frames`);
      return extra;
    });
    drawScoreboard(ctx, view, world);
    drawFrameGraph(ctx, view, frameTimes, frameHead);
    if (app.net && showNet) drawNetgraph(ctx, view, app.net);
    const feed: Array<{ text: string; age: number }> = recent(hud.feed, world.time, 4);
    if (app.notice && now - app.matchStartedAt < 8000)
      feed.unshift({ text: `⚠ ${app.notice}`, age: 0 });
    drawFeed(ctx, view, feed);
    drawHelp(ctx, view, app.net ? HELP.online : HELP.offline);
  }
}

function onFrame(info: FrameInfo): void {
  frameTimes[frameHead] = info.deltaMs;
  frameHead = (frameHead + 1) % frameTimes.length;
  probe?.onFrame(info);
}

const loop = createLoop({
  step: STEP,
  simulate,
  render: (alpha) => span("render", () => renderFrame(alpha)),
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
    ship: () => app.local?.get(app.local.players.get(LOCAL_PLAYER)?.shipId),
  };
}

void boot();
void fetchServerBuild();

// Lab 8: installable (PWA). The service worker only caches the static files for a fast second
// start; the game itself needs the server, so there is no offline mode to pretend.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // not supported here (an http:// origin other than localhost): the game works the same
    });
  });
}
