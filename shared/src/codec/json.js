import { MAX_INPUTS_PER_MESSAGE, PROTOCOL_VERSION } from "../protocol/protocol.js";
import { CodecError } from "./binary.js";

/**
 * The JSON codec: the same messages as codec/binary.js, as text. Kept behind ?codec=json for the
 * comparison table — it carries full float64 precision and every field name, every tick.
 */

export function encodeSnapshot(msg) {
  return JSON.stringify({ v: PROTOCOL_VERSION, ...msg });
}

export function decodeSnapshot(text) {
  const { v, ...msg } = JSON.parse(text);
  if (v !== PROTOCOL_VERSION || msg.type !== "snapshot") throw new CodecError("not a v1 snapshot");
  return msg;
}

export function encodeInput({ seq, inputs }) {
  return JSON.stringify({ v: PROTOCOL_VERSION, type: "input", seq, inputs });
}

const CONTROL_KEYS = ["brake", "fire", "thrust", "turn"];

/**
 * Validates the fields of a parsed JSON input message (the server calls this after JSON.parse and
 * the version check). Returns { type, seq, inputs } or throws CodecError.
 */
export function validateInput(obj) {
  const keys = Object.keys(obj).sort().join();
  if (keys !== "inputs,seq,type" && keys !== "inputs,seq,type,v")
    throw new CodecError("input: unexpected fields");
  const { seq, inputs } = obj;
  if (!Number.isInteger(seq) || seq < 0 || seq > 0xffffffff) throw new CodecError("input: bad seq");
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > MAX_INPUTS_PER_MESSAGE)
    throw new CodecError("input: 1–16 inputs");
  const clean = inputs.map((c) => {
    if (typeof c !== "object" || c === null || Array.isArray(c))
      throw new CodecError("input: not an object");
    if (Object.keys(c).sort().join() !== CONTROL_KEYS.join())
      throw new CodecError("input: fields must be turn, thrust, brake, fire");
    if (![-1, 0, 1].includes(c.turn)) throw new CodecError("input: turn must be -1, 0 or 1");
    for (const k of ["thrust", "brake", "fire"])
      if (typeof c[k] !== "boolean") throw new CodecError(`input: ${k} must be a boolean`);
    return { turn: c.turn, thrust: c.thrust, brake: c.brake, fire: c.fire };
  });
  return { type: "input", seq, inputs: clean };
}

export function decodeInput(text) {
  const obj = JSON.parse(text);
  if (obj?.v !== PROTOCOL_VERSION || obj.type !== "input") throw new CodecError("not a v1 input");
  return validateInput(obj);
}
