/**
 * Lab 7, property-based tests (fast-check): instead of examples, invariants checked on hundreds of
 * generated inputs; a failure is shrunk to the smallest input that still breaks the property.
 */
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { CODECS, CodecError, SIZE, snapshotSize } from "../src/codec/index.ts";
import { asPlayerId, asSeq } from "../src/ids.ts";
import { worldHash } from "../src/net/hash.ts";
import type { EntityState, ProtocolEvent, Snapshot } from "../src/protocol/protocol.ts";
import {
  encodeMessage,
  packButtons,
  parseClientMessage,
  unpackButtons,
} from "../src/protocol/protocol.ts";
import { ARENAS } from "../src/sim/arenas.ts";
import { createArena } from "../src/sim/game.ts";
import { addPlayer, spawnShipFor } from "../src/sim/players.ts";
import { integrate, SHIP } from "../src/sim/ship.ts";
import { Vector2 } from "../src/sim/vector.ts";
import { controls, entity, event, snapshot } from "./arbitraries.ts";

const bin = CODECS.bin;

/** The quantization the spec promises, field by field. */
function expectEntityClose(got: EntityState, want: EntityState): void {
  expect(got.kind).toBe(want.kind);
  expect(got.id).toBe(want.id);
  expect(Math.abs(got.x - want.x)).toBeLessThanOrEqual(Math.abs(want.x) * 6e-8 + 1e-9);
  expect(Math.abs(got.y - want.y)).toBeLessThanOrEqual(Math.abs(want.y) * 6e-8 + 1e-9);
  expect(Math.abs(got.angle - want.angle)).toBeLessThanOrEqual(5.01e-5);
  if (got.kind === "ship" && want.kind === "ship") {
    expect(got.slot).toBe(want.slot);
    expect(got.hp).toBe(want.hp);
    expect([got.thrust, got.invulnerable]).toEqual([want.thrust, want.invulnerable]);
    // times are rounded up: a running cooldown never decodes as zero
    expect(got.cooldown).toBeGreaterThanOrEqual(want.cooldown - 1e-9);
    expect(got.cooldown - want.cooldown).toBeLessThanOrEqual(0.004 + 1e-9);
    for (const k of ["shield", "rapid", "homing"] as const) {
      expect(got[k]).toBeGreaterThanOrEqual(want[k] - 1e-9);
      expect(got[k] - want[k]).toBeLessThanOrEqual(0.1 + 1e-9);
    }
  } else if (got.kind === "bullet" && want.kind === "bullet") {
    expect(Math.abs(got.vx - want.vx)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(got.vy - want.vy)).toBeLessThanOrEqual(0.5);
    expect([got.owner, got.homing, got.seq16]).toEqual([want.owner, want.homing, want.seq16]);
  } else if (got.kind === "asteroid" && want.kind === "asteroid") {
    expect([got.size, got.shape, got.hunter]).toEqual([want.size, want.shape, want.hunter]);
  } else if (got.kind === "pickup" && want.kind === "pickup") {
    expect(got.effect).toBe(want.effect);
    expect(got.ttl - want.ttl).toBeLessThanOrEqual(0.1 + 1e-9);
  }
}

function expectEventClose(got: ProtocolEvent, want: ProtocolEvent): void {
  expect({ ...got, x: 0, y: 0 }).toEqual({ ...want, x: 0, y: 0 });
  expect(Math.abs(got.x - want.x)).toBeLessThanOrEqual(Math.abs(want.x) * 6e-8 + 1e-9);
}

function expectSnapshotClose(got: Snapshot, want: Snapshot): void {
  expect([got.type, got.tick, got.ack]).toEqual([want.type, want.tick, want.ack]);
  expect(got.players).toEqual(want.players);
  expect(got.entities.length).toBe(want.entities.length);
  got.entities.forEach((e, i) => {
    const w = want.entities[i];
    if (w) expectEntityClose(e, w);
  });
  expect(got.events.length).toBe(want.events.length);
  got.events.forEach((e, i) => {
    const w = want.events[i];
    if (w) expectEventClose(e, w);
  });
}

describe("codec properties", () => {
  test("round trip: decode(encode(s)) ≈ s, every field within its quantization", () => {
    fc.assert(
      fc.property(snapshot, (s) => {
        expectSnapshotClose(bin.decodeSnapshot(bin.encodeSnapshot(s)), s);
      }),
      { numRuns: 300 },
    );
  });

  test("the JSON codec's round trip is exact (and passes the zod schema) — except for −0", () => {
    // The first run failed and shrank to one ship with `angle: -0`: JSON.stringify(-0) is "0".
    // Harmless for an angle, but it is not "exact"; the expected side goes through JSON too.
    fc.assert(
      fc.property(snapshot, (s) => {
        const expected: unknown = JSON.parse(JSON.stringify(s));
        expect(CODECS.json.decodeSnapshot(CODECS.json.encodeSnapshot(s))).toEqual(expected);
      }),
      { numRuns: 150 },
    );
  });

  test("length: the encoded frame is exactly as long as the spec says", () => {
    fc.assert(
      fc.property(snapshot, (s) => {
        const bytes = bin.encodeSnapshot(s);
        let expected = SIZE.SNAPSHOT_HEADER + SIZE.PLAYER * s.players.length;
        for (const e of s.entities) expected += SIZE.ENTITY[e.kind];
        for (const e of s.events) expected += SIZE.EVENT[e.type];
        expect(bytes.byteLength).toBe(expected);
        expect(snapshotSize(s)).toBe(expected);
      }),
    );
  });

  test("garbage: any bytes decode to a snapshot or throw CodecError — nothing else", () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ maxLength: 200 }),
        fc.boolean(),
        fc.boolean(),
        (bytes, asInput, header) => {
          // half the time, a valid header in front, so the fuzzer gets past the first two bytes
          if (bytes.length >= 2 && header) {
            bytes[0] = asInput ? 1 : 2;
            bytes[1] = 1;
          }
          try {
            if (asInput) bin.decodeInput(bytes);
            else bin.decodeSnapshot(bytes);
          } catch (err) {
            expect(err).toBeInstanceOf(CodecError);
          }
        },
      ),
      { numRuns: 3000 },
    );
  });

  test("a truncated valid frame is always a CodecError", () => {
    fc.assert(
      fc.property(snapshot, fc.nat(), (s, cut) => {
        const bytes = bin.encodeSnapshot(s);
        const n = cut % bytes.byteLength;
        expect(() => bin.decodeSnapshot(bytes.subarray(0, n))).toThrow(CodecError);
      }),
      { numRuns: 200 },
    );
  });

  test("buttons: every Controls survives the packed byte", () => {
    fc.assert(
      fc.property(controls, (c) => {
        expect(unpackButtons(packButtons(c))).toEqual(c);
      }),
    );
  });

  test("a single entity or event round-trips on its own", () => {
    fc.assert(
      fc.property(entity, event, (e, ev) => {
        const s: Snapshot = {
          type: "snapshot",
          tick: ev.tick,
          ack: asSeq(0),
          players: [],
          entities: [e],
          events: [ev],
        };
        expectSnapshotClose(bin.decodeSnapshot(bin.encodeSnapshot(s)), s);
      }),
    );
  });
});

describe("parseClientMessage properties", () => {
  const text = (max: number) =>
    fc
      .string({ minLength: 1, maxLength: max, unit: "grapheme-ascii" })
      // biome-ignore lint/suspicious/noControlCharactersInRegex: generating text without them is the point
      .filter((s) => s.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(s));
  const valid = fc.oneof(
    fc.record({ type: fc.constant("join"), room: text(64), name: text(16) }),
    fc.record({ type: fc.constant("chat"), text: text(200) }),
    fc.record({ type: fc.constant("leave") }),
    fc.record({ type: fc.constant("ping"), t: fc.double({ min: 0, max: 1e12, noNaN: true }) }),
    fc.record({
      type: fc.constant("netsim"),
      lag: fc.integer({ min: 0, max: 10_000 }),
      jitter: fc.integer({ min: 0, max: 10_000 }),
      drop: fc.integer({ min: 0, max: 100 }),
    }),
    fc.record({
      type: fc.constant("input"),
      seq: fc.integer({ min: 0, max: 0xffff_0000 }),
      inputs: fc.array(controls, { minLength: 1, maxLength: 16 }),
    }),
  );

  test("accepts every valid message", () => {
    fc.assert(
      fc.property(valid, (msg) => {
        const r = parseClientMessage(JSON.stringify({ v: 1, ...msg }));
        expect(r.ok, JSON.stringify(r)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  /** A mutation that always makes a message invalid: wrong version, an extra field, a field of the wrong type, a missing field. */
  const mutation = fc.constantFrom("version", "extra", "wrongType", "missing", "unknownType");
  test("rejects every mutation of a valid message, with a close code", () => {
    fc.assert(
      fc.property(valid, mutation, (msg, how) => {
        const obj: Record<string, unknown> = { v: 1, ...msg };
        const fields = Object.keys(msg).filter((k) => k !== "type");
        if (how === "version") obj.v = 2;
        else if (how === "extra") obj.admin = true;
        else if (how === "unknownType") obj.type = "teleport";
        else if (how === "wrongType") {
          const k = fields[0];
          if (k === undefined) obj.v = "1";
          else obj[k] = { nested: true };
        } else {
          const k = fields[0];
          if (k === undefined) obj.type = undefined;
          else delete obj[k];
        }
        const r = parseClientMessage(JSON.stringify(obj));
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.code).toBeGreaterThanOrEqual(4000);
      }),
      { numRuns: 500 },
    );
  });

  test("encodeMessage → parseClientMessage is the identity on valid messages", () => {
    fc.assert(
      fc.property(
        valid.filter((m) => m.type !== "input"),
        (msg) => {
          const r = parseClientMessage(encodeMessage(msg));
          expect(r.ok && r.msg.type).toBe(msg.type);
        },
      ),
    );
  });
});

describe("simulation properties", () => {
  test("ships stay in the arena over 1 000 random input steps (and never exceed max speed)", () => {
    // Only ships: a bullet fired this step is spawned at the muzzle, unwrapped, and wrapped by its
    // first update — the first version of this property checked every entity and found exactly that.
    fc.assert(
      fc.property(
        fc.array(controls, { minLength: 1000, maxLength: 1000 }),
        fc.nat(),
        (inputs, seed) => {
          const world = createArena({ seed, arena: ARENAS.belt });
          const a = asPlayerId("a");
          addPlayer(world, { id: a, name: "A" });
          spawnShipFor(world, a);
          const bad: string[] = [];
          inputs.forEach((input, t) => {
            world.step(1 / 30, new Map([[a, input]]));
            for (const e of world.ofKind("ship")) {
              const { x, y } = e.pos;
              if (!(x >= 0 && x < world.width && y >= 0 && y < world.height))
                bad.push(`t${t} (${x}, ${y})`);
              if (e.vel.length() > SHIP.maxSpeed + 1e-9) bad.push(`t${t} speed ${e.vel.length()}`);
            }
          });
          expect(bad).toEqual([]);
        },
      ),
      { numRuns: 10, endOnFailure: true },
    );
  });

  test("integrate: speed is bounded and drag never speeds a coasting ship up", () => {
    fc.assert(
      fc.property(
        fc.double({ min: -600, max: 600, noNaN: true }),
        fc.double({ min: -600, max: 600, noNaN: true }),
        fc.double({ min: -4, max: 4, noNaN: true }),
        controls,
        (vx, vy, angle, c) => {
          const body = { pos: new Vector2(0, 0), vel: new Vector2(vx, vy), angle };
          const next = integrate(body, c, 1 / 30);
          expect(next.vel.length()).toBeLessThanOrEqual(SHIP.maxSpeed + 1e-9);
          if (!c.thrust && !c.brake)
            expect(next.vel.length()).toBeLessThanOrEqual(body.vel.length() + 1e-9);
        },
      ),
    );
  });

  test("determinism: the same seed and inputs give the same world, tick by tick", () => {
    fc.assert(
      fc.property(
        fc.array(controls, { minLength: 60, maxLength: 200 }),
        fc.nat(),
        (inputs, seed) => {
          const run = () => {
            const world = createArena({ seed, arena: ARENAS.classic });
            const a = asPlayerId("a");
            addPlayer(world, { id: a, name: "A" });
            spawnShipFor(world, a);
            return inputs.map((input) => {
              world.step(1 / 30, new Map([[a, input]]));
              return worldHash(world);
            });
          };
          expect(run()).toEqual(run());
        },
      ),
      { numRuns: 15, endOnFailure: true },
    );
  });
});
