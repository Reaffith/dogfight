import {
  asEntityId,
  asSeq,
  assertNever,
  asTick,
  type EntityId,
  isEntityId,
  isSlot,
  type Slot,
} from "../ids.ts";
import {
  EFFECTS,
  EVENTS,
  KINDS,
  MAX_INPUTS_PER_MESSAGE,
  NO_SLOT,
  packButtons,
  SIZES,
  unpackButtons,
} from "../protocol/constants.ts";
import type {
  EntityState,
  InputFrame,
  PlayerState,
  ProtocolEvent,
  Snapshot,
} from "../protocol/protocol.ts";
import type { Controls } from "../sim/controls.ts";
import { CodecError } from "./errors.ts";

export { CodecError };

/**
 * Binary format v1 — the spec. Written before the code; the code follows it line by line.
 *
 * Every number is LITTLE-ENDIAN (DataView with littleEndian = true everywhere): x86 and ARM are
 * little-endian, so the bytes in memory and on the wire are in the same order, but the format says
 * so explicitly instead of depending on the CPU — a typed array would use the platform's order.
 *
 * Every frame starts with two bytes:
 *   u8  type      0x01 INPUT (client → server), 0x02 SNAPSHOT (server → client)
 *   u8  version   BINARY_VERSION (1); any other value is rejected
 *
 * INPUT — 7 + n bytes, n = 1…16 (the inputs not yet acknowledged, oldest first, so a lost frame is
 * covered by the next one):
 *   u32 firstSeq                seq of buttons[0]; buttons[i] has seq firstSeq + i
 *   u8  n
 *   u8  buttons[n]              protocol.packButtons: bit0 thrust, bit1 brake, bit2 fire,
 *                               bits 3–4 turn + 1 (0 left, 1 none, 2 right), bits 5–7 zero
 *
 * SNAPSHOT — 14 + 11·p + Σ entity + Σ event bytes:
 *   u32 tick
 *   u32 ack                     last input seq the server applied for this client
 *   u8  p, u16 e, u8 v          number of players, entities, events
 *   p × PLAYER (11):            u8 slot, u16 shipId (0 = none), u32 score, u16 kills, u16 deaths
 *   e × ENTITY:                 u16 id, u8 kind (0 ship, 1 bullet, 2 asteroid, 3 pickup),
 *                               f32 x, f32 y, i16 angle (radians × 10 000)        — 13 bytes, then
 *     ship (+15 = 28):          f32 vx, f32 vy, u8 slot, u8 hp, u8 flags (bit0 thrust,
 *                               bit1 invulnerable), u8 cooldown (×250, i.e. 4 ms units),
 *                               u8 shield, u8 rapid, u8 homing (seconds left × 10)
 *     bullet (+8 = 21):         i16 vx, i16 vy (px/s), u8 owner slot, u8 flags (bit0 homing),
 *                               u16 seq16 (low 16 bits of the firing input's seq)
 *     asteroid (+5 = 18):       u8 size index | hunter << 7, u32 shape
 *     pickup (+2 = 15):         u8 effect index, u8 ttl (seconds × 10)
 *   v × EVENT:                  u8 type (index in protocol.EVENTS), u32 tick, f32 x, f32 y
 *                               — 13 bytes, then
 *     fired (+2):               u8 slot, u8 homing
 *     hit (+1):                 u8 target kind
 *     exploded (+2):            u8 what (0 ship, 2 asteroid), u8 slot (ship) or size index
 *     kill (+2):                u8 victim slot, u8 killer slot
 *     score (+3):               u8 slot, u16 delta
 *     pickup (+2):              u8 slot, u8 effect index
 * Ids are 1–65535 (0 = none where a field allows it). Slots are 0–7; 255 means "nobody"; any other
 * value is rejected. Quantization: angle ±0.00005 rad; f32 positions ±0.00003 px
 * at x = 1600; times are rounded up (a cooldown that is still running never decodes as 0).
 */
export const BINARY_VERSION = 1;
export const FRAME = Object.freeze({ INPUT: 0x01, SNAPSHOT: 0x02 });
export const SIZE = Object.freeze({
  INPUT_HEADER: 7,
  SNAPSHOT_HEADER: 14,
  PLAYER: 11,
  ENTITY: Object.freeze({ ship: 28, bullet: 21, asteroid: 18, pickup: 15 }),
  EVENT: Object.freeze({ fired: 15, hit: 14, exploded: 15, kill: 15, score: 16, pickup: 15 }),
});
const ANGLE_SCALE = 10_000;

const clampInt = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Math.round(v)));
const slotByte = (slot: Slot | null): number => slot ?? NO_SLOT;
const tenths = (seconds: number): number => clampInt(Math.ceil(seconds * 10 - 1e-9), 0, 255);

/** A DataView with a cursor. Writes assume the buffer was sized by the spec. */
class Writer {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly view: DataView<ArrayBuffer>;
  at = 0;

  constructor(size: number) {
    this.bytes = new Uint8Array(size);
    this.view = new DataView(this.bytes.buffer);
  }
  u8(v: number): void {
    this.view.setUint8(this.at, v);
    this.at += 1;
  }
  u16(v: number): void {
    this.view.setUint16(this.at, v, true);
    this.at += 2;
  }
  i16(v: number): void {
    this.view.setInt16(this.at, v, true);
    this.at += 2;
  }
  u32(v: number): void {
    this.view.setUint32(this.at, v, true);
    this.at += 4;
  }
  f32(v: number): void {
    this.view.setFloat32(this.at, v, true);
    this.at += 4;
  }
}

/**
 * Reads with bounds and range checks: a short or garbled frame is a CodecError, never a RangeError
 * deep inside. Accepts `unknown` — the decoder is the validator of a binary frame.
 */
class Reader {
  readonly view: DataView;
  at = 0;

  constructor(data: unknown) {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
    if (!ArrayBuffer.isView(bytes)) throw new CodecError("not binary data");
    // a Node Buffer is often a slice of a larger pooled ArrayBuffer: respect byteOffset
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  need(n: number): void {
    if (this.at + n > this.view.byteLength) throw new CodecError(`truncated at byte ${this.at}`);
  }
  u8(): number {
    this.need(1);
    const v = this.view.getUint8(this.at);
    this.at += 1;
    return v;
  }
  u16(): number {
    this.need(2);
    const v = this.view.getUint16(this.at, true);
    this.at += 2;
    return v;
  }
  i16(): number {
    this.need(2);
    const v = this.view.getInt16(this.at, true);
    this.at += 2;
    return v;
  }
  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.at, true);
    this.at += 4;
    return v;
  }
  f32(): number {
    this.need(4);
    const v = this.view.getFloat32(this.at, true);
    this.at += 4;
    return v;
  }
  /** A slot byte: 0–7, or 255 = nobody. Anything else is not a frame this server wrote. */
  slot(): Slot | null {
    const b = this.u8();
    if (b === NO_SLOT) return null;
    if (!isSlot(b)) throw new CodecError(`slot ${b}`);
    return b;
  }
  entityId(): EntityId {
    const id = this.u16();
    if (!isEntityId(id)) throw new CodecError(`entity id ${id}`);
    return id;
  }
  /** One of `list` by its index byte. */
  pick<T>(list: readonly T[], what: string): T {
    const i = this.u8();
    const item = list[i];
    if (item === undefined) throw new CodecError(`unknown ${what} index ${i}`);
    return item;
  }
  end(): void {
    if (this.at !== this.view.byteLength)
      throw new CodecError(`${this.view.byteLength - this.at} unexpected trailing bytes`);
  }
}

function header(r: Reader, type: number): void {
  const t = r.u8();
  if (t !== type) throw new CodecError(`frame type ${t}, expected ${type}`);
  const version = r.u8();
  if (version !== BINARY_VERSION) throw new CodecError(`binary version ${version}`);
}

function indexIn<T>(list: readonly T[], value: T, what: string): number {
  const i = list.indexOf(value);
  if (i < 0) throw new CodecError(`unknown ${what} ${String(value)}`);
  return i;
}

// ------------------------------------------------------------------------- input

export function encodeInput({
  seq,
  inputs,
}: Pick<InputFrame, "seq" | "inputs">): Uint8Array<ArrayBuffer> {
  if (inputs.length < 1 || inputs.length > MAX_INPUTS_PER_MESSAGE)
    throw new CodecError(`${inputs.length} inputs in one message`);
  const w = new Writer(SIZE.INPUT_HEADER + inputs.length);
  w.u8(FRAME.INPUT);
  w.u8(BINARY_VERSION);
  w.u32(seq);
  w.u8(inputs.length);
  for (const input of inputs) w.u8(packButtons(input));
  return w.bytes;
}

export function decodeInput(data: unknown): InputFrame {
  const r = new Reader(data);
  header(r, FRAME.INPUT);
  const seq = asSeq(r.u32());
  const n = r.u8();
  if (n < 1 || n > MAX_INPUTS_PER_MESSAGE) throw new CodecError(`${n} inputs in one message`);
  if (seq + n - 1 > 0xffff_ffff) throw new CodecError("input seq past 2^32 - 1");
  const inputs: Controls[] = [];
  for (let i = 0; i < n; i++) {
    const input = unpackButtons(r.u8());
    if (!input) throw new CodecError(`invalid buttons byte in input ${i}`);
    inputs.push(input);
  }
  r.end();
  return { type: "input", seq, inputs };
}

// ------------------------------------------------------------------------- snapshot

export function snapshotSize(msg: Snapshot): number {
  let size = SIZE.SNAPSHOT_HEADER + SIZE.PLAYER * msg.players.length;
  for (const e of msg.entities) size += SIZE.ENTITY[e.kind];
  for (const ev of msg.events) size += SIZE.EVENT[ev.type];
  return size;
}

function writeEntity(w: Writer, e: EntityState): void {
  w.u16(e.id);
  w.u8(indexIn(KINDS, e.kind, "kind"));
  w.f32(e.x);
  w.f32(e.y);
  w.i16(clampInt(e.angle * ANGLE_SCALE, -32767, 32767));
  switch (e.kind) {
    case "ship":
      w.f32(e.vx);
      w.f32(e.vy);
      w.u8(slotByte(e.slot));
      w.u8(clampInt(e.hp, 0, 255));
      w.u8((e.thrust ? 1 : 0) | (e.invulnerable ? 2 : 0));
      w.u8(clampInt(Math.ceil(e.cooldown * 250 - 1e-9), 0, 255));
      w.u8(tenths(e.shield));
      w.u8(tenths(e.rapid));
      w.u8(tenths(e.homing));
      return;
    case "bullet":
      w.i16(clampInt(e.vx, -32767, 32767));
      w.i16(clampInt(e.vy, -32767, 32767));
      w.u8(slotByte(e.owner));
      w.u8(e.homing ? 1 : 0);
      w.u16(e.seq16 & 0xffff);
      return;
    case "asteroid":
      w.u8(indexIn(SIZES, e.size, "size") | (e.hunter ? 0x80 : 0));
      w.u32(e.shape >>> 0);
      return;
    case "pickup":
      w.u8(indexIn(EFFECTS, e.effect, "effect"));
      w.u8(tenths(e.ttl));
      return;
    default:
      assertNever(e, "entity kind");
  }
}

function writeEvent(w: Writer, ev: ProtocolEvent): void {
  w.u8(indexIn(EVENTS, ev.type, "event"));
  w.u32(ev.tick);
  w.f32(ev.x);
  w.f32(ev.y);
  switch (ev.type) {
    case "fired":
      w.u8(slotByte(ev.slot));
      w.u8(ev.homing ? 1 : 0);
      return;
    case "hit":
      w.u8(indexIn(KINDS, ev.target, "kind"));
      return;
    case "exploded":
      if (ev.what === "ship") {
        w.u8(0);
        w.u8(slotByte(ev.slot));
      } else {
        w.u8(2);
        w.u8(indexIn(SIZES, ev.size, "size"));
      }
      return;
    case "kill":
      w.u8(slotByte(ev.victim));
      w.u8(slotByte(ev.killer));
      return;
    case "score":
      w.u8(slotByte(ev.slot));
      w.u16(clampInt(ev.delta, 0, 0xffff));
      return;
    case "pickup":
      w.u8(slotByte(ev.slot));
      w.u8(indexIn(EFFECTS, ev.effect, "effect"));
      return;
    default:
      assertNever(ev, "event type");
  }
}

export function encodeSnapshot(msg: Snapshot): Uint8Array<ArrayBuffer> {
  const w = new Writer(snapshotSize(msg));
  w.u8(FRAME.SNAPSHOT);
  w.u8(BINARY_VERSION);
  w.u32(msg.tick);
  w.u32(msg.ack);
  w.u8(msg.players.length);
  w.u16(msg.entities.length);
  w.u8(msg.events.length);
  for (const p of msg.players) {
    w.u8(p.slot);
    w.u16(p.shipId ?? 0);
    w.u32(clampInt(p.score, 0, 0xffffffff));
    w.u16(clampInt(p.kills, 0, 0xffff));
    w.u16(clampInt(p.deaths, 0, 0xffff));
  }
  for (const e of msg.entities) writeEntity(w, e);
  for (const ev of msg.events) writeEvent(w, ev);
  return w.bytes;
}

function readPlayer(r: Reader): PlayerState {
  const slot = r.slot();
  if (slot === null) throw new CodecError("player without a slot");
  const ship = r.u16();
  if (ship !== 0 && !isEntityId(ship)) throw new CodecError(`ship id ${ship}`);
  return {
    slot,
    shipId: ship === 0 ? null : asEntityId(ship),
    score: r.u32(),
    kills: r.u16(),
    deaths: r.u16(),
  };
}

function readEntity(r: Reader): EntityState {
  const id = r.entityId();
  const kind = r.pick(KINDS, "kind");
  const x = r.f32();
  const y = r.f32();
  const angle = r.i16() / ANGLE_SCALE;
  switch (kind) {
    case "ship": {
      const vx = r.f32();
      const vy = r.f32();
      const slot = r.slot();
      const hp = r.u8();
      const flags = r.u8();
      return {
        id,
        kind,
        x,
        y,
        angle,
        vx,
        vy,
        slot,
        hp,
        thrust: (flags & 1) !== 0,
        invulnerable: (flags & 2) !== 0,
        cooldown: r.u8() / 250,
        shield: r.u8() / 10,
        rapid: r.u8() / 10,
        homing: r.u8() / 10,
      };
    }
    case "bullet":
      return {
        id,
        kind,
        x,
        y,
        angle,
        vx: r.i16(),
        vy: r.i16(),
        owner: r.slot(),
        homing: (r.u8() & 1) !== 0,
        seq16: r.u16(),
      };
    case "asteroid": {
      const b = r.u8();
      const size = SIZES[b & 0x7f];
      if (size === undefined) throw new CodecError(`unknown size index ${b & 0x7f}`);
      return { id, kind, x, y, angle, size, hunter: (b & 0x80) !== 0, shape: r.u32() };
    }
    case "pickup":
      return { id, kind, x, y, angle, effect: r.pick(EFFECTS, "effect"), ttl: r.u8() / 10 };
    default:
      return assertNever(kind, "entity kind");
  }
}

function readEvent(r: Reader): ProtocolEvent {
  const type = r.pick(EVENTS, "event");
  const tick = asTick(r.u32());
  const x = r.f32();
  const y = r.f32();
  switch (type) {
    case "fired":
      return { tick, x, y, type, slot: r.slot(), homing: r.u8() !== 0 };
    case "hit": {
      const target = r.pick(KINDS, "kind");
      if (target !== "ship" && target !== "asteroid") throw new CodecError(`hit ${target}`);
      return { tick, x, y, type, target };
    }
    case "exploded": {
      const what = r.u8();
      if (what === 0) return { tick, x, y, type, what: "ship", slot: r.slot() };
      if (what === 2) return { tick, x, y, type, what: "asteroid", size: r.pick(SIZES, "size") };
      throw new CodecError(`exploded what ${what}`);
    }
    case "kill":
      return { tick, x, y, type, victim: r.slot(), killer: r.slot() };
    case "score":
      return { tick, x, y, type, slot: r.slot(), delta: r.u16() };
    case "pickup":
      return { tick, x, y, type, slot: r.slot(), effect: r.pick(EFFECTS, "effect") };
    default:
      return assertNever(type, "event type");
  }
}

export function decodeSnapshot(data: unknown): Snapshot {
  const r = new Reader(data);
  header(r, FRAME.SNAPSHOT);
  const tick = asTick(r.u32());
  const ack = asSeq(r.u32());
  const np = r.u8();
  const ne = r.u16();
  const nv = r.u8();
  const players: PlayerState[] = [];
  for (let i = 0; i < np; i++) players.push(readPlayer(r));
  const entities: EntityState[] = [];
  for (let i = 0; i < ne; i++) entities.push(readEntity(r));
  const events: ProtocolEvent[] = [];
  for (let i = 0; i < nv; i++) events.push(readEvent(r));
  r.end();
  return { type: "snapshot", tick, ack, players, entities, events };
}
