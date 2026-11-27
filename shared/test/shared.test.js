import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { CODECS, CodecError, SIZE, snapshotSize } from "../src/codec/index.ts";
import { worldHash } from "../src/net/hash.ts";
import { lerpEntity, SnapshotBuffer } from "../src/net/interpolate.ts";
import { predictStep, reconcile, shipState } from "../src/net/prediction.ts";
import { runScriptedMatch } from "../src/net/scripted.ts";
import { buildSnapshot, toProtocolEvent } from "../src/net/snapshot.ts";
import {
  EFFECTS,
  EVENTS,
  KINDS,
  packButtons,
  parseClientMessage,
  SIZES,
  unpackButtons,
} from "../src/protocol/protocol.ts";
import { ARENAS } from "../src/sim/arenas.ts";
import { HOLD } from "../src/sim/controls.ts";
import { createGame } from "../src/sim/game.ts";
import { addPlayer, spawnShipFor } from "../src/sim/players.ts";
import { mulberry32 } from "../src/sim/random.ts";
import { integrate, SHIP } from "../src/sim/ship.ts";
import { World } from "../src/sim/world.ts";

const bin = CODECS.bin;

describe("shared/ runs anywhere", () => {
  const files = (dir) =>
    readdirSync(new URL(`../src/${dir}/`, import.meta.url)).map((f) => [
      `${dir}/${f}`,
      readFileSync(new URL(`../src/${dir}/${f}`, import.meta.url), "utf8"),
    ]);
  const root = readdirSync(new URL("../src/", import.meta.url))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => [f, readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")]);
  const all = [...root, ...["sim", "net", "protocol", "codec"].flatMap(files)];
  const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

  test("imports only its own relative files and zod: no DOM, no node: built-ins, no other packages", () => {
    for (const [file, src] of all) {
      for (const [, spec] of src.matchAll(/from\s+"([^"]+)"/g))
        assert.ok(
          spec.startsWith("./") || spec.startsWith("../") || spec === "zod",
          `${file} imports ${spec}`,
        );
      assert.doesNotMatch(
        code(src),
        /\b(document|window|AudioContext|localStorage|process|Buffer|require)\b/,
        file,
      );
    }
  });

  test("the simulation reads no clock and no Math.random", () => {
    for (const [file, src] of files("sim"))
      assert.doesNotMatch(code(src), /Math\.random|Date\.now|performance\.now|new Date/, file);
  });

  test("the arenas the client loads as JSON are the ones the server runs", () => {
    for (const [id, arena] of Object.entries(ARENAS)) {
      const json = JSON.parse(
        readFileSync(
          new URL(`../../client/public/assets/arenas/${id}.json`, import.meta.url),
          "utf8",
        ),
      );
      assert.deepEqual(json, { ...arena });
    }
  });
});

describe("determinism", () => {
  test("the TypeScript migration (Lab 6) changed no bit: the scripted match has its Lab 5 hash", () => {
    assert.equal(worldHash(runScriptedMatch({ ticks: 1000 })), "22f7cef2");
    assert.equal(worldHash(runScriptedMatch({ ticks: 1000, seed: 7 })), "ae73299d");
  });

  test("same seed, same inputs → same hash, in a fresh world every time", () => {
    const a = worldHash(runScriptedMatch({ ticks: 1000 }));
    const b = worldHash(runScriptedMatch({ ticks: 1000 }));
    assert.equal(a, b);
    assert.match(a, /^[0-9a-f]{8}$/);
    assert.notEqual(worldHash(runScriptedMatch({ ticks: 1000, seed: 7 })), a, "the seed matters");
  });

  test("one Math.random() in the step, and two runs disagree", () => {
    const noisy = () =>
      worldHash(
        runScriptedMatch({
          ticks: 300,
          step: (world) => {
            const ship = world.get(world.players.get("a").shipId);
            if (ship) ship.vel = ship.vel.scale(1 + (Math.random() - 0.5) * 1e-6);
          },
        }),
      );
    assert.notEqual(noisy(), noisy());
  });

  test("entity ids belong to the world: they fit a u16 and never collide when they wrap", () => {
    const world = new World();
    const ids = new Set();
    addPlayer(world, { id: "a", name: "A" });
    const keep = spawnShipFor(world, "a", { x: 10, y: 10 });
    for (let i = 0; i < 70_000; i++) {
      const s = spawnShipFor(world, "a", { x: 10, y: 10 });
      ids.add(s.id);
      world.despawn(s.id);
      world.step(0);
    }
    assert.ok(Math.max(...ids) <= 65535);
    assert.ok(
      !ids.has(keep.id) || world.get(keep.id) === keep,
      "a live id is never handed out again",
    );
  });
});

describe("prediction", () => {
  test("predictStep reproduces the server's Ship.update bit for bit", () => {
    const world = new World({ width: 1600, height: 900 }); // no asteroids: nothing to bounce off
    addPlayer(world, { id: "p", name: "P" });
    const ship = spawnShipFor(world, "p", { x: 1590, y: 450, angle: 0.3 });
    ship.invulnerable = 0;
    let state = shipState({
      x: ship.pos.x,
      y: ship.pos.y,
      vx: 0,
      vy: 0,
      angle: 0.3,
      cooldown: 0,
      rapid: 0,
    });
    let shots = 0;
    let fired = 0;
    world.on("fired", () => {
      fired += 1;
    });
    for (let t = 0; t < 400; t++) {
      const input = {
        turn: [-1, 0, 1][t % 3],
        thrust: t % 4 !== 0,
        brake: t % 50 === 0,
        fire: t % 9 === 0,
      };
      world.step(1 / 30, new Map([["p", input]]));
      const r = predictStep(state, input, 1 / 30, world);
      state = r.state;
      if (r.shot) shots += 1;
    }
    assert.equal(state.pos.x, ship.pos.x);
    assert.equal(state.pos.y, ship.pos.y);
    assert.equal(state.vel.x, ship.vel.x);
    assert.equal(state.angle, ship.angle);
    assert.equal(state.cooldown, ship.cooldown);
    assert.equal(shots, fired, "the client predicts exactly the shots the server fires");
    assert.ok(fired > 10);
  });

  test("reconcile: server state + replay of unacknowledged inputs = what the client predicted", () => {
    const arena = { width: 1600, height: 900 };
    const inputs = Array.from({ length: 12 }, (_, i) => ({
      seq: i + 1,
      input: { turn: (i % 3) - 1, thrust: true, brake: false, fire: false },
    }));
    let client = shipState({ x: 100, y: 100, vx: 0, vy: 0, angle: 0, cooldown: 0, rapid: 0 });
    let server = client;
    for (const p of inputs) client = predictStep(client, p.input, 1 / 30, arena).state;
    for (const p of inputs.slice(0, 7)) server = predictStep(server, p.input, 1 / 30, arena).state;
    const snap = {
      x: server.pos.x,
      y: server.pos.y,
      vx: server.vel.x,
      vy: server.vel.y,
      angle: server.angle,
      cooldown: 0,
      rapid: 0,
    };
    const r = reconcile(snap, inputs, 7, 1 / 30, arena);
    assert.deepEqual(
      r.pending.map((p) => p.seq),
      [8, 9, 10, 11, 12],
    );
    assert.equal(r.state.pos.x, client.pos.x);
    assert.equal(r.state.pos.y, client.pos.y);
  });

  test("HOLD: a tick without input does not move the ship at all", () => {
    const world = new World();
    addPlayer(world, { id: "p", name: "P" });
    const ship = spawnShipFor(world, "p", { x: 500, y: 500 });
    world.step(1 / 30, new Map([["p", { turn: 0, thrust: true, brake: false, fire: false }]]));
    const before = { pos: ship.pos, vel: ship.vel };
    world.step(1 / 30, new Map([["p", HOLD]]));
    assert.equal(ship.pos, before.pos);
    assert.equal(ship.vel, before.vel);
  });

  test("the nondeterministic integrate of the experiment really is", () => {
    const body = shipState({ x: 0, y: 0, vx: 0, vy: 0, angle: 0, cooldown: 0, rapid: 0 });
    const noisy = () =>
      integrate(body, { turn: 0, thrust: true }, 1 / 30, {
        ...SHIP,
        thrust: SHIP.thrust * (0.9 + Math.random() * 0.2),
      }).vel.x;
    assert.notEqual(noisy(), noisy());
  });
});

describe("interpolation", () => {
  const snap = (tick, x) => ({ tick, entities: [{ id: 1, kind: "ship", x, y: 0, angle: 0 }] });

  test("SnapshotBuffer brackets a tick, drops stale snapshots, holds when starved", () => {
    const buf = new SnapshotBuffer(4);
    for (const t of [10, 11, 13]) assert.equal(buf.push(snap(t, t)), true);
    assert.equal(buf.push(snap(12, 0)), false, "older than the newest");
    let br = buf.bracket(12);
    assert.deepEqual([br.a.tick, br.b.tick, br.t], [11, 13, 0.5]);
    br = buf.bracket(14.5);
    assert.deepEqual([br.a.tick, br.starved], [13, true]);
    buf.push(snap(14, 0));
    buf.push(snap(15, 0));
    assert.equal(buf.items.length, 4);
    assert.equal(buf.bracket(0).a.tick, 11);
  });

  test("lerpEntity takes the short way through the seam and the short arc", () => {
    const arena = { width: 1600, height: 900 };
    const e = lerpEntity(
      { id: 1, x: 1590, y: 5, angle: 3.1 },
      { id: 1, x: 10, y: 895, angle: -3.1 },
      0.5,
      arena,
    );
    assert.ok(Math.abs(e.x - 1600) < 1e-9 && Math.abs(e.y) < 1e-9);
    assert.ok(Math.abs(Math.abs(e.angle) - Math.PI) < 0.05);
    assert.deepEqual(
      lerpEntity({ id: 2, x: 1 }, undefined, 0.5, arena).x,
      1,
      "gone in b: stays at a",
    );
  });
});

/** A random but valid snapshot (seeded): the generator for the round-trip properties below. */
function randomSnapshot(rand) {
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const f = (min, max) => min + rand() * (max - min);
  const slot = () => (rand() < 0.1 ? null : Math.floor(rand() * 8));
  const players = Array.from({ length: Math.floor(rand() * 9) }, (_, i) => ({
    slot: i,
    shipId: rand() < 0.1 ? null : 1 + Math.floor(rand() * 65535),
    score: Math.floor(rand() * 1e6),
    kills: Math.floor(rand() * 500),
    deaths: Math.floor(rand() * 500),
  }));
  const entities = Array.from({ length: Math.floor(rand() * 60) }, () => {
    const kind = pick(KINDS);
    const e = {
      id: 1 + Math.floor(rand() * 65535),
      kind,
      x: f(0, 2000),
      y: f(0, 1125),
      angle: f(-Math.PI, Math.PI),
    };
    if (kind === "ship")
      return {
        ...e,
        vx: f(-480, 480),
        vy: f(-480, 480),
        slot: slot(),
        hp: Math.floor(rand() * 101),
        thrust: rand() < 0.5,
        invulnerable: rand() < 0.5,
        cooldown: f(0, 0.25),
        shield: f(0, 6),
        rapid: 0,
        homing: f(0, 8),
      };
    if (kind === "bullet")
      return {
        ...e,
        vx: f(-1100, 1100),
        vy: f(-1100, 1100),
        owner: slot(),
        homing: rand() < 0.3,
        seq16: Math.floor(rand() * 65536),
      };
    if (kind === "asteroid")
      return { ...e, size: pick(SIZES), shape: Math.floor(rand() * 1e6), hunter: rand() < 0.3 };
    return { ...e, effect: pick(EFFECTS), ttl: f(0, 14) };
  });
  const events = Array.from({ length: Math.floor(rand() * 12) }, () => {
    const type = pick(EVENTS);
    const ev = { tick: Math.floor(rand() * 1e6), x: f(0, 1600), y: f(0, 900), type };
    if (type === "fired") return { ...ev, slot: slot(), homing: rand() < 0.5 };
    if (type === "hit") return { ...ev, target: pick(["ship", "asteroid"]) };
    if (type === "exploded")
      return rand() < 0.5
        ? { ...ev, what: "ship", slot: slot() }
        : { ...ev, what: "asteroid", size: pick(SIZES) };
    if (type === "kill") return { ...ev, victim: slot(), killer: slot() };
    if (type === "score") return { ...ev, slot: slot(), delta: pick([20, 50, 100, 200]) };
    return { ...ev, slot: slot(), effect: pick(EFFECTS) };
  });
  return {
    type: "snapshot",
    tick: Math.floor(rand() * 2 ** 32),
    ack: Math.floor(rand() * 2 ** 32),
    players,
    entities,
    events,
  };
}

/** Field by field, with the tolerance the spec promises for each quantized field. */
function assertClose(actual, expected, path = "") {
  if (typeof expected === "number") {
    const key = path.split(".").at(-1);
    const tol = {
      x: 2e-4,
      y: 2e-4,
      vx: 0.51,
      vy: 0.51,
      angle: 5.1e-5,
      cooldown: 0.0041,
      shield: 0.11,
      rapid: 0.11,
      homing: 0.11,
      ttl: 0.11,
    }[key];
    if (key === "vx" || key === "vy") {
      if (path.includes("bullet")) return assert.ok(Math.abs(actual - expected) <= 0.51, path);
      return assert.ok(Math.abs(actual - expected) <= Math.abs(expected) * 1e-6 + 1e-6, path);
    }
    if (tol != null)
      return assert.ok(Math.abs(actual - expected) <= tol, `${path}: ${actual} vs ${expected}`);
    return assert.equal(actual, expected, path);
  }
  if (Array.isArray(expected)) {
    assert.equal(actual.length, expected.length, path);
    for (const [i, v] of expected.entries())
      assertClose(actual[i], v, `${path}[${i}]${v?.kind ? `.${v.kind}` : ""}`);
    return;
  }
  if (expected && typeof expected === "object") {
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), path);
    for (const k of Object.keys(expected)) assertClose(actual[k], expected[k], `${path}.${k}`);
    return;
  }
  assert.equal(actual, expected, path);
}

describe("codecs", () => {
  test("binary round trip: 300 random snapshots, every field within its quantization", () => {
    const rand = mulberry32(5);
    for (let i = 0; i < 300; i++) {
      const msg = randomSnapshot(rand);
      const bytes = bin.encodeSnapshot(msg);
      assert.equal(bytes.byteLength, snapshotSize(msg), "length = the spec's formula");
      assertClose(bin.decodeSnapshot(bytes), msg);
    }
  });

  test("JSON round trip is exact", () => {
    const rand = mulberry32(6);
    for (let i = 0; i < 50; i++) {
      const msg = randomSnapshot(rand);
      assert.deepEqual(CODECS.json.decodeSnapshot(CODECS.json.encodeSnapshot(msg)), msg);
    }
  });

  test("sizes per the spec", () => {
    const one = (entities, events = []) =>
      bin.encodeSnapshot({ type: "snapshot", tick: 1, ack: 1, players: [], entities, events })
        .byteLength;
    assert.equal(one([]), SIZE.SNAPSHOT_HEADER);
    const ship = {
      id: 1,
      kind: "ship",
      x: 0,
      y: 0,
      angle: 0,
      vx: 0,
      vy: 0,
      slot: 0,
      hp: 100,
      thrust: false,
      invulnerable: false,
      cooldown: 0,
      shield: 0,
      rapid: 0,
      homing: 0,
    };
    assert.equal(one([ship]) - SIZE.SNAPSHOT_HEADER, 28);
    assert.equal(bin.encodeInput({ seq: 1, inputs: [{ turn: 0 }] }).byteLength, 8);
  });

  test("inputs: every button combination survives both codecs", () => {
    const all = [];
    for (const turn of [-1, 0, 1])
      for (const thrust of [false, true])
        for (const brake of [false, true])
          for (const fire of [false, true]) all.push({ turn, thrust, brake, fire });
    for (const c of all) assert.deepEqual(unpackButtons(packButtons(c)), c);
    for (let i = 0; i < all.length; i += 16) {
      const msg = { seq: 4_000_000_000 + i, inputs: all.slice(i, i + 16) };
      assert.deepEqual(bin.decodeInput(bin.encodeInput(msg)), { type: "input", ...msg });
      assert.deepEqual(CODECS.json.decodeInput(CODECS.json.encodeInput(msg)), {
        type: "input",
        ...msg,
      });
    }
  });

  test("garbage is a CodecError, never a crash: random bytes, every truncation, bad version, trailing bytes", () => {
    const rand = mulberry32(9);
    for (let i = 0; i < 2000; i++) {
      const junk = new Uint8Array(Math.floor(rand() * 64)).map(() => Math.floor(rand() * 256));
      for (const decode of [bin.decodeSnapshot, bin.decodeInput]) {
        try {
          decode(junk);
        } catch (err) {
          assert.ok(err instanceof CodecError, `${err.name}: ${err.message}`);
        }
      }
    }
    const good = bin.encodeSnapshot(randomSnapshot(mulberry32(3)));
    for (let n = 0; n < good.byteLength; n++)
      assert.throws(() => bin.decodeSnapshot(good.subarray(0, n)), CodecError);
    const badVersion = good.slice();
    badVersion[1] = 2;
    assert.throws(() => bin.decodeSnapshot(badVersion), /binary version 2/);
    const longer = new Uint8Array(good.byteLength + 1);
    longer.set(good);
    assert.throws(() => bin.decodeSnapshot(longer), /trailing/);
    assert.throws(() => bin.decodeInput(new Uint8Array([1, 1, 0, 0, 0, 0, 1, 0b11000])), /buttons/);
    assert.throws(() => bin.decodeInput(new Uint8Array([1, 1, 0, 0, 0, 0, 17])), /17 inputs/);
  });

  test("a Node Buffer that is a slice of a bigger buffer decodes correctly (byteOffset)", () => {
    const frame = bin.encodeInput({
      seq: 42,
      inputs: [{ turn: 1, thrust: true, brake: false, fire: true }],
    });
    const pool = new Uint8Array(100);
    pool.set(frame, 37);
    assert.equal(bin.decodeInput(pool.subarray(37, 37 + frame.byteLength)).seq, 42);
  });

  test("JSON inputs are validated field by field (the zod schema in protocol.ts)", () => {
    const ok = {
      type: "input",
      seq: 1,
      inputs: [{ turn: 0, thrust: true, brake: false, fire: false }],
    };
    const decode = (msg) => CODECS.json.decodeInput(JSON.stringify({ v: 1, ...msg }));
    assert.deepEqual(decode(ok), ok);
    assert.deepEqual(parseClientMessage(JSON.stringify({ v: 1, ...ok })), { ok: true, msg: ok });
    for (const bad of [
      { ...ok, seq: -1 },
      { ...ok, seq: 1.5 },
      { ...ok, extra: 1 },
      { ...ok, inputs: [] },
      { ...ok, inputs: [{ turn: 2, thrust: true, brake: false, fire: false }] },
      { ...ok, inputs: [{ turn: 0, thrust: "yes", brake: false, fire: false }] },
      { ...ok, inputs: [{ turn: 0, thrust: true, brake: false, fire: false, x: 500 }] },
      { ...ok, inputs: Array(17).fill(ok.inputs[0]) },
      { ...ok, seq: 0xffff_ffff, inputs: [ok.inputs[0], ok.inputs[0]] },
    ]) {
      assert.throws(() => decode(bad), CodecError);
      assert.equal(parseClientMessage(JSON.stringify({ v: 1, ...bad })).ok, false);
    }
  });
});

describe("snapshots of a real world", () => {
  test("buildSnapshot maps player ids to slots and skips explosions", () => {
    const world = createGame({ arena: ARENAS.classic });
    for (let i = 0; i < 10; i++)
      world.step(1 / 30, new Map([["p1", { turn: 0, thrust: true, brake: false, fire: true }]]));
    const slots = new Map([
      ["p1", 0],
      ["bot", 1],
    ]);
    const snap = buildSnapshot(world, { tick: 10, ack: 9, slots });
    assert.deepEqual(
      snap.players.map((p) => p.slot),
      [0, 1],
    );
    const ships = snap.entities.filter((e) => e.kind === "ship");
    assert.deepEqual(ships.map((s) => s.slot).sort(), [0, 1]);
    assert.ok(snap.entities.some((e) => e.kind === "bullet" && e.owner === 0 && e.seq16 === 0));
    assert.ok(snap.entities.every((e) => e.kind !== "explosion"));
    assert.ok(snap.entities.every((e) => e.angle > -Math.PI - 1e-9 && e.angle <= Math.PI));
    const bytes = bin.encodeSnapshot(snap);
    assert.equal(bin.decodeSnapshot(bytes).entities.length, snap.entities.length);
  });

  test("toProtocolEvent", () => {
    const slotOf = (id) => ({ a: 0, b: 1 })[id] ?? null;
    assert.deepEqual(
      toProtocolEvent({ type: "kill", victim: "a", killer: null, x: 1, y: 2 }, 5, slotOf),
      {
        tick: 5,
        x: 1,
        y: 2,
        type: "kill",
        victim: 0,
        killer: null,
      },
    );
    // an event type the switch doesn't know is a compile error now; at runtime it throws
    assert.throws(() => toProtocolEvent({ type: "something", x: 0, y: 0 }, 5, slotOf), /unhandled/);
  });
});
