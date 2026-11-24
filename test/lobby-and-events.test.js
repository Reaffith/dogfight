import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { listRooms } from "../server/rooms.js";
import { Lobby } from "../src/lobby/lobby.js";
import { Asteroid } from "../src/sim/asteroid.js";
import { IDLE } from "../src/sim/controls.js";
import { addPlayer, spawnShipFor } from "../src/sim/players.js";
import { World } from "../src/sim/world.js";
import { attachHud } from "../src/ui/hud.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROOMS = {
  rooms: [
    { id: "a", name: "A", arena: "classic", players: 1, maxPlayers: 2 },
    { id: "full", name: "Full", arena: "belt", players: 2, maxPlayers: 2 },
  ],
};

/** fetchJson stand-in that records signals and answers after `delay` (or never, if `hang`). */
function fakeRooms({ delay = 0, hang = false, fail = null } = {}) {
  const fn = (_url, { signal }) => {
    fn.signals.push(signal);
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      if (hang) {
        const keepAlive = setTimeout(() => {}, 60_000); // see test/loader.test.js
        signal.addEventListener("abort", () => clearTimeout(keepAlive), { once: true });
        return;
      }
      setTimeout(() => (fail ? reject(fail) : resolve(structuredClone(ROOMS))), delay);
    });
  };
  fn.signals = [];
  return fn;
}
function record(target, types) {
  const log = [];
  for (const t of types) target.addEventListener(t, (e) => log.push([t, e.detail]));
  return log;
}

test("Lobby: refresh dispatches 'rooms'", async () => {
  const lobby = new Lobby({ fetchJson: fakeRooms() });
  const log = record(lobby, ["loading", "rooms", "error"]);
  await lobby.refresh();
  assert.deepEqual(
    log.map((l) => l[0]),
    ["loading", "rooms"],
  );
  assert.equal(lobby.rooms.length, 2);
});

test("Lobby: every request has a timeout (AbortSignal.timeout)", async () => {
  const lobby = new Lobby({ fetchJson: fakeRooms({ hang: true }), timeoutMs: 40 });
  const log = record(lobby, ["error"]);
  await lobby.refresh();
  assert.equal(log.length, 1);
  assert.match(log[0][1].message, /no answer in 40 ms/);
});

test("Lobby: stop() aborts the request in flight and nothing is reported afterwards", async () => {
  const fetchJson = fakeRooms({ delay: 100 });
  const lobby = new Lobby({ fetchJson, intervalMs: 1000 });
  const log = record(lobby, ["rooms", "error"]);
  lobby.start();
  await sleep(10);
  lobby.stop();
  await sleep(150);
  assert.equal(fetchJson.signals[0].aborted, true);
  assert.deepEqual(log, []);
});

test("Lobby: refreshes on an interval while active, and only then", async () => {
  const fetchJson = fakeRooms();
  const lobby = new Lobby({ fetchJson, intervalMs: 20 });
  lobby.start();
  await sleep(75);
  lobby.stop();
  const calls = fetchJson.signals.length;
  assert.ok(calls >= 3, `${calls} calls`);
  await sleep(60);
  assert.equal(fetchJson.signals.length, calls);
});

test("Lobby: a newer refresh supersedes (aborts) the older one", async () => {
  const fetchJson = fakeRooms({ delay: 50 });
  const lobby = new Lobby({ fetchJson });
  const first = lobby.refresh();
  const second = lobby.refresh();
  await Promise.all([first, second]);
  assert.equal(fetchJson.signals[0].aborted, true);
  assert.equal(fetchJson.signals[1].aborted, false);
});

test("Lobby: join validates, then stops polling and announces the room", async () => {
  const fetchJson = fakeRooms();
  const lobby = new Lobby({ fetchJson, intervalMs: 20 });
  const log = record(lobby, ["error", "join"]);
  lobby.start();
  await sleep(5);
  assert.equal(lobby.join("full", "Taras"), false);
  assert.equal(lobby.join("a", "   "), false);
  assert.equal(lobby.join("a", "Taras"), true);
  assert.deepEqual(
    log.map(([t, d]) => (t === "error" ? d.message : d.room.id)),
    ["Full is full", "enter a name", "a"],
  );
  assert.equal(lobby.active, false);
});

test("rooms API: player counts stay within limits and change over time", () => {
  const a = listRooms(0);
  const b = listRooms(5000 * 7);
  assert.ok(a.every((r) => r.players >= 0 && r.players <= r.maxPlayers));
  assert.notDeepEqual(
    a.map((r) => r.players),
    b.map((r) => r.players),
  );
});

// ---------------------------------------------------------------- event bus
test("World is an EventTarget: fired, hit, exploded and score are CustomEvents", () => {
  const world = new World();
  addPlayer(world, { id: "p1", name: "You" });
  spawnShipFor(world, "p1", { x: 300, y: 450, angle: 0 });
  world.spawn(new Asteroid({ x: 420, y: 450, size: "small" }));
  const log = record(world, ["fired", "hit", "exploded", "score"]);
  for (let i = 0; i < 60; i++) world.step(1 / 60, new Map([["p1", { ...IDLE, fire: true }]]));
  const types = new Set(log.map((l) => l[0]));
  assert.deepEqual([...types].sort(), ["exploded", "fired", "hit", "score"]);
  const exploded = log.find((l) => l[0] === "exploded")[1];
  assert.equal(exploded.kind, "asteroid");
});

test("the simulation imports nothing outside sim/ (no audio, HUD, DOM, lobby)", () => {
  const dir = new URL("../src/sim/", import.meta.url);
  for (const file of readdirSync(dir)) {
    const src = readFileSync(new URL(file, dir), "utf8");
    for (const [, spec] of src.matchAll(/from\s+"([^"]+)"/g)) {
      assert.ok(spec.startsWith("./") && !spec.includes("/", 2), `${file} imports ${spec}`);
    }
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""); // comments may say "window"
    assert.doesNotMatch(code, /\b(document|window|AudioContext|localStorage)\b/, file);
  }
});

test("HUD listens to the world; aborting the signal removes its listeners", () => {
  const world = new World();
  addPlayer(world, { id: "p1", name: "You" });
  const c = new AbortController();
  const hud = attachHud(world, { signal: c.signal });
  world.emit("pickup", { player: "p1", effect: "shield" });
  world.emit("score", { player: "p1", delta: 50, x: 1, y: 2 });
  assert.equal(hud.feed.at(-1).text, "You picked up shield");
  assert.equal(hud.popups.at(-1).text, "+50");
  c.abort();
  world.emit("pickup", { player: "p1", effect: "rapid" });
  assert.equal(hud.feed.length, 1);
});
