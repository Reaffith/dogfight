/**
 * Protocol v1, shared by the client and the server. Lab 4 had JSON text messages only (v0);
 * Lab 5 adds the game: inputs go up and snapshots come down, binary by default (codec/binary.js)
 * or JSON (codec/json.js) for comparison. Control messages (join, chat, leave, ping, netsim) stay JSON.
 */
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

/** Codes after which reconnecting would only repeat the mistake. */
export const FATAL_CLOSE_CODES = new Set([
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
export const KINDS = Object.freeze(["ship", "bullet", "asteroid", "pickup"]);
export const SIZES = Object.freeze(["large", "medium", "small"]);
export const EFFECTS = Object.freeze(["shield", "rapid", "homing"]);
export const EVENTS = Object.freeze(["fired", "hit", "exploded", "kill", "score", "pickup"]);
export const NO_SLOT = 255; // "no player" in a u8 slot field
export const MAX_SLOTS = 8;
export const MAX_INPUTS_PER_MESSAGE = 16;

/**
 * One step of controls in one byte: bit0 thrust, bit1 brake, bit2 fire, bits 3–4 turn + 1
 * (0 = left, 1 = none, 2 = right). Bits 5–7 are zero; turn + 1 = 3 is invalid.
 */
export function packButtons({ turn = 0, thrust = false, brake = false, fire = false }) {
  return (thrust ? 1 : 0) | (brake ? 2 : 0) | (fire ? 4 : 0) | ((Math.sign(turn) + 1) << 3);
}

/** The inverse of packButtons; returns null for a byte no client can produce. */
export function unpackButtons(byte) {
  if (!Number.isInteger(byte) || byte < 0 || byte > 0b11111) return null;
  const turnBits = (byte >> 3) & 3;
  if (turnBits === 3) return null;
  return {
    turn: turnBits - 1,
    thrust: (byte & 1) !== 0,
    brake: (byte & 2) !== 0,
    fire: (byte & 4) !== 0,
  };
}
