/**
 * Wire protocol v0: JSON text frames { v: 0, type, ...fields }. The server validates every incoming
 * message before touching it — the client is not trusted, even though we wrote it (anyone can open
 * a WebSocket with a script). Unknown type, wrong shape, extra fields, wrong version, binary frames:
 * the socket is closed with a specific code. Lab 6 types this protocol; Lab 5 makes part of it binary.
 *
 * client → server   join { room, name }   chat { text }   leave {}
 * server → client   welcome { id, room, players }   roster { players, change }   chat { from, text, t }
 */
export const PROTOCOL_VERSION = 0;

export const CLOSE = Object.freeze({
  NORMAL: 1000,
  GOING_AWAY: 1001, // server shutting down
  PROTOCOL_ERROR: 1002, // malformed frames (ws closes with it itself)
  TOO_BIG: 1009, // over maxPayload (ws closes with it itself)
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

/** Close codes that mean "your client is broken": reconnecting would fail the same way. */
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

export const LIMITS = Object.freeze({ name: 16, text: 200, room: 64 });

// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;

function text(min, max) {
  return (value) => {
    if (typeof value !== "string") return "must be a string";
    const trimmed = value.trim();
    if (trimmed.length < min || trimmed.length > max) return `length must be ${min}..${max}`;
    if (CONTROL.test(value)) return "control characters are not allowed";
    return null;
  };
}

const SCHEMAS = {
  join: { room: text(1, LIMITS.room), name: text(1, LIMITS.name) },
  chat: { text: text(1, LIMITS.text) },
  leave: {},
};

const fail = (code, reason) => ({ ok: false, code, reason });

/** Parses and validates one incoming frame. Returns { ok: true, msg } or { ok: false, code, reason }. */
export function parseClientMessage(data, isBinary = false) {
  if (isBinary) return fail(CLOSE.BAD_SHAPE, "binary frames are not part of protocol v0");
  let msg;
  try {
    msg = JSON.parse(typeof data === "string" ? data : data.toString("utf8"));
  } catch {
    return fail(CLOSE.BAD_JSON, "not JSON");
  }
  if (msg === null || typeof msg !== "object" || Array.isArray(msg))
    return fail(CLOSE.BAD_SHAPE, "not an object");
  if (msg.v !== PROTOCOL_VERSION) return fail(CLOSE.BAD_VERSION, `expected v=${PROTOCOL_VERSION}`);
  const schema = Object.hasOwn(SCHEMAS, msg.type) ? SCHEMAS[msg.type] : null;
  if (!schema)
    return fail(
      CLOSE.UNKNOWN_TYPE,
      `unknown type ${JSON.stringify(String(msg.type).slice(0, 20))}`,
    );
  for (const key of Object.keys(msg)) {
    if (key !== "v" && key !== "type" && !Object.hasOwn(schema, key))
      return fail(CLOSE.BAD_SHAPE, `unexpected field "${key}"`);
  }
  const clean = { type: msg.type };
  for (const [key, check] of Object.entries(schema)) {
    const problem = check(msg[key]);
    if (problem) return fail(CLOSE.BAD_SHAPE, `${key}: ${problem}`);
    clean[key] = msg[key].trim();
  }
  return { ok: true, msg: clean };
}

export function encode(type, payload = {}) {
  return JSON.stringify({ v: PROTOCOL_VERSION, type, ...payload });
}
