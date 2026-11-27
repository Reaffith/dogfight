/**
 * fast-check generators for the protocol: every value they produce is valid by the schemas in
 * protocol.ts, so a property can say "for every valid snapshot…" and mean it.
 */
import fc from "fast-check";
import { asEntityId, asSeq, asSlot, asTick } from "../src/ids.ts";
import type {
  EntityState,
  PlayerState,
  ProtocolEvent,
  Snapshot,
} from "../src/protocol/protocol.ts";
import { EFFECTS, SIZES } from "../src/protocol/protocol.ts";
import type { Controls } from "../src/sim/controls.ts";

const f32ish = (min: number, max: number) =>
  fc.double({ min, max, noNaN: true, noDefaultInfinity: true });
const slot = fc.integer({ min: 0, max: 7 }).map(asSlot);
const optSlot = fc.option(slot, { nil: null, freq: 8 });
const id = fc.integer({ min: 1, max: 0xffff }).map(asEntityId);
const tick = fc.integer({ min: 0, max: 0xffff_ffff }).map(asTick);
const angle = f32ish(-Math.PI, Math.PI);
const pos = { id, x: f32ish(0, 2000), y: f32ish(0, 1125), angle };

export const controls: fc.Arbitrary<Controls> = fc.record({
  turn: fc.constantFrom(-1, 0, 1),
  thrust: fc.boolean(),
  brake: fc.boolean(),
  fire: fc.boolean(),
});

export const entity: fc.Arbitrary<EntityState> = fc.oneof(
  fc.record({
    ...pos,
    kind: fc.constant("ship"),
    vx: f32ish(-480, 480),
    vy: f32ish(-480, 480),
    slot: optSlot,
    hp: fc.integer({ min: 0, max: 100 }),
    thrust: fc.boolean(),
    invulnerable: fc.boolean(),
    cooldown: f32ish(0, 0.25),
    shield: f32ish(0, 6),
    rapid: f32ish(0, 6),
    homing: f32ish(0, 8),
  }),
  fc.record({
    ...pos,
    kind: fc.constant("bullet"),
    vx: f32ish(-1100, 1100),
    vy: f32ish(-1100, 1100),
    owner: optSlot,
    homing: fc.boolean(),
    seq16: fc.integer({ min: 0, max: 0xffff }),
  }),
  fc.record({
    ...pos,
    kind: fc.constant("asteroid"),
    size: fc.constantFrom(...SIZES),
    shape: fc.integer({ min: 0, max: 0xffff_ffff }),
    hunter: fc.boolean(),
  }),
  fc.record({
    ...pos,
    kind: fc.constant("pickup"),
    effect: fc.constantFrom(...EFFECTS),
    ttl: f32ish(0, 14),
  }),
);

const at = { tick, x: f32ish(0, 1600), y: f32ish(0, 900) };
export const event: fc.Arbitrary<ProtocolEvent> = fc.oneof(
  fc.record({ ...at, type: fc.constant("fired"), slot: optSlot, homing: fc.boolean() }),
  fc.record({ ...at, type: fc.constant("hit"), target: fc.constantFrom("ship", "asteroid") }),
  fc.record({ ...at, type: fc.constant("exploded"), what: fc.constant("ship"), slot: optSlot }),
  fc.record({
    ...at,
    type: fc.constant("exploded"),
    what: fc.constant("asteroid"),
    size: fc.constantFrom(...SIZES),
  }),
  fc.record({ ...at, type: fc.constant("kill"), victim: optSlot, killer: optSlot }),
  fc.record({
    ...at,
    type: fc.constant("score"),
    slot: optSlot,
    delta: fc.integer({ min: 0, max: 0xffff }),
  }),
  fc.record({
    ...at,
    type: fc.constant("pickup"),
    slot: optSlot,
    effect: fc.constantFrom(...EFFECTS),
  }),
);

export const players: fc.Arbitrary<PlayerState[]> = fc
  .uniqueArray(slot, { maxLength: 8 })
  .chain((slots) =>
    fc.tuple(
      ...slots.map((s) =>
        fc.record({
          slot: fc.constant(s),
          shipId: fc.option(id, { nil: null }),
          score: fc.integer({ min: 0, max: 0xffff_ffff }),
          kills: fc.integer({ min: 0, max: 0xffff }),
          deaths: fc.integer({ min: 0, max: 0xffff }),
        }),
      ),
    ),
  );

export const snapshot: fc.Arbitrary<Snapshot> = fc.record({
  type: fc.constant("snapshot"),
  tick,
  ack: fc.integer({ min: 0, max: 0xffff_ffff }).map(asSeq),
  players,
  entities: fc.array(entity, { maxLength: 40 }),
  events: fc.array(event, { maxLength: 12 }),
});
