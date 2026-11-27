import {
  EFFECTS,
  EVENTS,
  KINDS,
  MAX_INPUTS_PER_MESSAGE,
  NO_SLOT,
  packButtons,
  SIZES,
  unpackButtons,
} from "../protocol/protocol.js";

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
 *                               u16 seq (low 16 bits of the firing input's seq)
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
 * Slots are 0–7; 255 means "nobody". Quantization: angle ±0.00005 rad; f32 positions ±0.00003 px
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

export class CodecError extends Error {
  name = "CodecError";
}

const clampInt = (v, min, max) => Math.min(max, Math.max(min, Math.round(v)));
const slotByte = (slot) => (slot == null ? NO_SLOT : slot);
const slotOf = (byte) => (byte === NO_SLOT ? null : byte);
const tenths = (seconds) => clampInt(Math.ceil(seconds * 10 - 1e-9), 0, 255);

/** A DataView with a cursor. Writes assume the buffer was sized by the spec. */
class Writer {
  constructor(size) {
    this.bytes = new Uint8Array(size);
    this.view = new DataView(this.bytes.buffer);
    this.at = 0;
  }
  u8(v) {
    this.view.setUint8(this.at, v);
    this.at += 1;
  }
  u16(v) {
    this.view.setUint16(this.at, v, true);
    this.at += 2;
  }
  i16(v) {
    this.view.setInt16(this.at, v, true);
    this.at += 2;
  }
  u32(v) {
    this.view.setUint32(this.at, v, true);
    this.at += 4;
  }
  f32(v) {
    this.view.setFloat32(this.at, v, true);
    this.at += 4;
  }
}

/** Reads with bounds checks: a short or garbled frame is a CodecError, never a RangeError deep inside. */
class Reader {
  constructor(data) {
    if (data instanceof ArrayBuffer) data = new Uint8Array(data);
    if (!ArrayBuffer.isView(data)) throw new CodecError("not binary data");
    // a Node Buffer is often a slice of a larger pooled ArrayBuffer: respect byteOffset
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.at = 0;
  }
  need(n) {
    if (this.at + n > this.view.byteLength) throw new CodecError(`truncated at byte ${this.at}`);
  }
  u8() {
    this.need(1);
    return this.view.getUint8(this.at++);
  }
  u16() {
    this.need(2);
    const v = this.view.getUint16(this.at, true);
    this.at += 2;
    return v;
  }
  i16() {
    this.need(2);
    const v = this.view.getInt16(this.at, true);
    this.at += 2;
    return v;
  }
  u32() {
    this.need(4);
    const v = this.view.getUint32(this.at, true);
    this.at += 4;
    return v;
  }
  f32() {
    this.need(4);
    const v = this.view.getFloat32(this.at, true);
    this.at += 4;
    return v;
  }
  end() {
    if (this.at !== this.view.byteLength)
      throw new CodecError(`${this.view.byteLength - this.at} unexpected trailing bytes`);
  }
}

function header(r, type) {
  const t = r.u8();
  if (t !== type) throw new CodecError(`frame type ${t}, expected ${type}`);
  const version = r.u8();
  if (version !== BINARY_VERSION) throw new CodecError(`binary version ${version}`);
}

function indexIn(list, value, what) {
  const i = list.indexOf(value);
  if (i < 0) throw new CodecError(`unknown ${what} ${value}`);
  return i;
}

function itemOf(list, i, what) {
  if (i >= list.length) throw new CodecError(`unknown ${what} index ${i}`);
  return list[i];
}

// ------------------------------------------------------------------------- input

export function encodeInput({ seq, inputs }) {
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

export function decodeInput(data) {
  const r = new Reader(data);
  header(r, FRAME.INPUT);
  const seq = r.u32();
  const n = r.u8();
  if (n < 1 || n > MAX_INPUTS_PER_MESSAGE) throw new CodecError(`${n} inputs in one message`);
  const inputs = [];
  for (let i = 0; i < n; i++) {
    const input = unpackButtons(r.u8());
    if (!input) throw new CodecError(`invalid buttons byte in input ${i}`);
    inputs.push(input);
  }
  r.end();
  return { type: "input", seq, inputs };
}

// ------------------------------------------------------------------------- snapshot

export function snapshotSize(msg) {
  let size = SIZE.SNAPSHOT_HEADER + SIZE.PLAYER * msg.players.length;
  for (const e of msg.entities) size += SIZE.ENTITY[e.kind];
  for (const ev of msg.events) size += SIZE.EVENT[ev.type];
  return size;
}

export function encodeSnapshot(msg) {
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
  for (const e of msg.entities) {
    w.u16(e.id);
    w.u8(indexIn(KINDS, e.kind, "kind"));
    w.f32(e.x);
    w.f32(e.y);
    w.i16(clampInt(e.angle * ANGLE_SCALE, -32767, 32767));
    if (e.kind === "ship") {
      w.f32(e.vx);
      w.f32(e.vy);
      w.u8(slotByte(e.slot));
      w.u8(clampInt(e.hp, 0, 255));
      w.u8((e.thrust ? 1 : 0) | (e.invulnerable ? 2 : 0));
      w.u8(clampInt(Math.ceil(e.cooldown * 250 - 1e-9), 0, 255));
      w.u8(tenths(e.shield));
      w.u8(tenths(e.rapid));
      w.u8(tenths(e.homing));
    } else if (e.kind === "bullet") {
      w.i16(clampInt(e.vx, -32767, 32767));
      w.i16(clampInt(e.vy, -32767, 32767));
      w.u8(slotByte(e.owner));
      w.u8(e.homing ? 1 : 0);
      w.u16(e.seq & 0xffff);
    } else if (e.kind === "asteroid") {
      w.u8(indexIn(SIZES, e.size, "size") | (e.hunter ? 0x80 : 0));
      w.u32(e.shape >>> 0);
    } else {
      w.u8(indexIn(EFFECTS, e.effect, "effect"));
      w.u8(tenths(e.ttl));
    }
  }
  for (const ev of msg.events) {
    w.u8(indexIn(EVENTS, ev.type, "event"));
    w.u32(ev.tick);
    w.f32(ev.x);
    w.f32(ev.y);
    switch (ev.type) {
      case "fired":
        w.u8(slotByte(ev.slot));
        w.u8(ev.homing ? 1 : 0);
        break;
      case "hit":
        w.u8(indexIn(KINDS, ev.target, "kind"));
        break;
      case "exploded":
        w.u8(ev.what === "ship" ? 0 : 2);
        w.u8(ev.what === "ship" ? slotByte(ev.slot) : indexIn(SIZES, ev.size, "size"));
        break;
      case "kill":
        w.u8(slotByte(ev.victim));
        w.u8(slotByte(ev.killer));
        break;
      case "score":
        w.u8(slotByte(ev.slot));
        w.u16(clampInt(ev.delta, 0, 0xffff));
        break;
      case "pickup":
        w.u8(slotByte(ev.slot));
        w.u8(indexIn(EFFECTS, ev.effect, "effect"));
        break;
    }
  }
  return w.bytes;
}

export function decodeSnapshot(data) {
  const r = new Reader(data);
  header(r, FRAME.SNAPSHOT);
  const tick = r.u32();
  const ack = r.u32();
  const np = r.u8();
  const ne = r.u16();
  const nv = r.u8();
  const players = [];
  for (let i = 0; i < np; i++) {
    players.push({
      slot: r.u8(),
      shipId: r.u16(),
      score: r.u32(),
      kills: r.u16(),
      deaths: r.u16(),
    });
  }
  const entities = [];
  for (let i = 0; i < ne; i++) {
    const id = r.u16();
    const kind = itemOf(KINDS, r.u8(), "kind");
    const e = { id, kind, x: r.f32(), y: r.f32(), angle: r.i16() / ANGLE_SCALE };
    if (kind === "ship") {
      e.vx = r.f32();
      e.vy = r.f32();
      e.slot = slotOf(r.u8());
      e.hp = r.u8();
      const flags = r.u8();
      e.thrust = (flags & 1) !== 0;
      e.invulnerable = (flags & 2) !== 0;
      e.cooldown = r.u8() / 250;
      e.shield = r.u8() / 10;
      e.rapid = r.u8() / 10;
      e.homing = r.u8() / 10;
    } else if (kind === "bullet") {
      e.vx = r.i16();
      e.vy = r.i16();
      e.owner = slotOf(r.u8());
      e.homing = (r.u8() & 1) !== 0;
      e.seq = r.u16();
    } else if (kind === "asteroid") {
      const b = r.u8();
      e.size = itemOf(SIZES, b & 0x7f, "size");
      e.hunter = (b & 0x80) !== 0;
      e.shape = r.u32();
    } else {
      e.effect = itemOf(EFFECTS, r.u8(), "effect");
      e.ttl = r.u8() / 10;
    }
    entities.push(e);
  }
  const events = [];
  for (let i = 0; i < nv; i++) {
    const type = itemOf(EVENTS, r.u8(), "event");
    const ev = { tick: r.u32(), x: r.f32(), y: r.f32(), type };
    switch (type) {
      case "fired":
        ev.slot = slotOf(r.u8());
        ev.homing = r.u8() !== 0;
        break;
      case "hit":
        ev.target = itemOf(KINDS, r.u8(), "kind");
        break;
      case "exploded": {
        const what = r.u8();
        const b = r.u8();
        if (what === 0) {
          ev.what = "ship";
          ev.slot = slotOf(b);
        } else if (what === 2) {
          ev.what = "asteroid";
          ev.size = itemOf(SIZES, b, "size");
        } else throw new CodecError(`exploded what ${what}`);
        break;
      }
      case "kill":
        ev.victim = slotOf(r.u8());
        ev.killer = slotOf(r.u8());
        break;
      case "score":
        ev.slot = slotOf(r.u8());
        ev.delta = r.u16();
        break;
      case "pickup":
        ev.slot = slotOf(r.u8());
        ev.effect = itemOf(EFFECTS, r.u8(), "effect");
        break;
    }
    events.push(ev);
  }
  r.end();
  return { type: "snapshot", tick, ack, players, entities, events };
}
