import { CODECS, CodecError } from "@dogfight/shared/codec/index.js";
import { validateInput } from "@dogfight/shared/codec/json.js";
import { CLOSE, PROTOCOL_VERSION } from "@dogfight/shared/protocol/protocol.js";

/**
 * Wire protocol v1. The constants (version, close codes, tick rate) live in shared/ so the client
 * uses the same ones. The server validates every incoming message before touching it — the client is
 * not trusted, even though we wrote it (anyone can open a WebSocket with a script). Unknown type,
 * wrong shape, extra fields, wrong version, a garbled binary frame: the socket is closed with a code.
 *
 * client → server   JSON: join { room, name }  chat { text }  leave {}  ping { t }
 *                         netsim { lag, jitter, drop }  input { seq, inputs } (with ?codec=json)
 *                   binary: INPUT (shared/codec/binary.js)
 * server → client   JSON: welcome  roster  chat  match  players  pong  netsim  (snapshot with ?codec=json)
 *                   binary: SNAPSHOT
 */
export { CLOSE, FATAL_CLOSE_CODES, PROTOCOL_VERSION } from "@dogfight/shared/protocol/protocol.js";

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

function number(min, max) {
  return (value) =>
    typeof value === "number" && Number.isFinite(value) && value >= min && value <= max
      ? null
      : `must be a number in ${min}..${max}`;
}

const SCHEMAS = {
  join: { room: text(1, LIMITS.room), name: text(1, LIMITS.name) },
  chat: { text: text(1, LIMITS.text) },
  leave: {},
  ping: { t: number(0, Number.MAX_SAFE_INTEGER) },
  netsim: { lag: number(0, 10_000), jitter: number(0, 10_000), drop: number(0, 100) },
  input: null, // validated by the JSON codec (shared/codec/json.js)
};

const fail = (code, reason) => ({ ok: false, code, reason });

/** Parses and validates one incoming frame. Returns { ok: true, msg } or { ok: false, code, reason }. */
export function parseClientMessage(data, isBinary = false) {
  if (isBinary) {
    try {
      return { ok: true, msg: CODECS.bin.decodeInput(data) };
    } catch (err) {
      if (err instanceof CodecError) return fail(CLOSE.BAD_SHAPE, `binary input: ${err.message}`);
      throw err;
    }
  }
  let msg;
  try {
    msg = JSON.parse(typeof data === "string" ? data : data.toString("utf8"));
  } catch {
    return fail(CLOSE.BAD_JSON, "not JSON");
  }
  if (msg === null || typeof msg !== "object" || Array.isArray(msg))
    return fail(CLOSE.BAD_SHAPE, "not an object");
  if (msg.v !== PROTOCOL_VERSION) return fail(CLOSE.BAD_VERSION, `expected v=${PROTOCOL_VERSION}`);
  if (!Object.hasOwn(SCHEMAS, msg.type))
    return fail(
      CLOSE.UNKNOWN_TYPE,
      `unknown type ${JSON.stringify(String(msg.type).slice(0, 20))}`,
    );
  if (msg.type === "input") {
    try {
      return { ok: true, msg: validateInput(msg) };
    } catch (err) {
      if (err instanceof CodecError) return fail(CLOSE.BAD_SHAPE, err.message);
      throw err;
    }
  }
  const schema = SCHEMAS[msg.type];
  for (const key of Object.keys(msg)) {
    if (key !== "v" && key !== "type" && !Object.hasOwn(schema, key))
      return fail(CLOSE.BAD_SHAPE, `unexpected field "${key}"`);
  }
  const clean = { type: msg.type };
  for (const [key, check] of Object.entries(schema)) {
    const problem = check(msg[key]);
    if (problem) return fail(CLOSE.BAD_SHAPE, `${key}: ${problem}`);
    clean[key] = typeof msg[key] === "string" ? msg[key].trim() : msg[key];
  }
  return { ok: true, msg: clean };
}

export function encode(type, payload = {}) {
  return JSON.stringify({ v: PROTOCOL_VERSION, type, ...payload });
}
