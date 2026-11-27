/**
 * Protocol v1 constants: version, tick rate, close codes, the wire enumerations and the packed
 * buttons byte. No zod here — codec/binary.ts imports these without pulling in the schemas.
 */
import { MAX_SLOTS } from "../ids.ts";
import { ASTEROID_SIZES } from "../sim/asteroid.ts";
import type { Controls } from "../sim/controls.ts";
import { EFFECT_NAMES } from "../sim/pickup.ts";

export const PROTOCOL_VERSION = 1;

/** The server simulates and the client predicts at the same fixed rate. */
export const TICK_RATE = 30;
export const TICK_DT = 1 / TICK_RATE;
export const TICK_MS = 1000 / TICK_RATE;

/** WebSocket close codes (4000–4999 are ours). Reasons are short text. */
export const CLOSE = Object.freeze({
  NORMAL: 1000,
  GOING_AWAY: 1001,
  PROTOCOL_ERROR: 1002,
  TOO_BIG: 1009,
  BAD_JSON: 4000,
  UNKNOWN_TYPE: 4001,
  BAD_SHAPE: 4002,
  NOT_JOINED: 4003,
  ROOM_UNAVAILABLE: 4004,
  BAD_VERSION: 4005,
  JOIN_TIMEOUT: 4008,
  RATE_LIMITED: 4029,
  SLOW_CLIENT: 4030,
});
export type CloseCode = (typeof CLOSE)[keyof typeof CLOSE];

/** Codes after which reconnecting would only repeat the mistake. */
export const FATAL_CLOSE_CODES: ReadonlySet<number> = new Set<number>([
  CLOSE.TOO_BIG,
  CLOSE.BAD_JSON,
  CLOSE.UNKNOWN_TYPE,
  CLOSE.BAD_SHAPE,
  CLOSE.NOT_JOINED,
  CLOSE.ROOM_UNAVAILABLE,
  CLOSE.BAD_VERSION,
  CLOSE.RATE_LIMITED,
]);

/** Enumerations shared by both codecs: the index is the wire value. */
export const KINDS = ["ship", "bullet", "asteroid", "pickup"] as const;
export const SIZES = ASTEROID_SIZES;
export const EFFECTS = EFFECT_NAMES;
export const EVENTS = ["fired", "hit", "exploded", "kill", "score", "pickup"] as const;
export type WireKind = (typeof KINDS)[number];
export type WireEventType = (typeof EVENTS)[number];
export const NO_SLOT = 255; // "no player" in a u8 slot field
export { MAX_SLOTS };

export const CODEC_NAMES = ["bin", "json"] as const;
export type CodecName = (typeof CODEC_NAMES)[number];
export const MAX_INPUTS_PER_MESSAGE = 16;
export const LIMITS = Object.freeze({ name: 16, text: 200, room: 64 });

/**
 * One step of controls in one byte: bit0 thrust, bit1 brake, bit2 fire, bits 3–4 turn + 1
 * (0 = left, 1 = none, 2 = right). Bits 5–7 are zero; turn + 1 = 3 is invalid.
 */
export function packButtons({ turn, thrust, brake, fire }: Controls): number {
  return (thrust ? 1 : 0) | (brake ? 2 : 0) | (fire ? 4 : 0) | ((turn + 1) << 3);
}

/** The inverse of packButtons; returns null for a byte no client can produce. */
export function unpackButtons(byte: number): Controls | null {
  if (!Number.isInteger(byte) || byte < 0 || byte > 0b11111) return null;
  const turnBits = (byte >> 3) & 3;
  const turn = turnBits === 0 ? -1 : turnBits === 1 ? 0 : turnBits === 2 ? 1 : null;
  if (turn === null) return null;
  return { turn, thrust: (byte & 1) !== 0, brake: (byte & 2) !== 0, fire: (byte & 4) !== 0 };
}
