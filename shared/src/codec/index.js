import * as binary from "./binary.js";
import * as json from "./json.js";

export { BINARY_VERSION, CodecError, FRAME, SIZE, snapshotSize } from "./binary.js";

/**
 * Both codecs behind one interface, chosen per connection (?codec=json|bin):
 *   encodeSnapshot(msg) → Uint8Array | string      decodeSnapshot(data) → msg
 *   encodeInput({ seq, inputs }) → …                decodeInput(data) → { type, seq, inputs }
 */
export const CODECS = Object.freeze({
  bin: Object.freeze({
    name: "bin",
    binary: true,
    encodeSnapshot: binary.encodeSnapshot,
    decodeSnapshot: binary.decodeSnapshot,
    encodeInput: binary.encodeInput,
    decodeInput: binary.decodeInput,
  }),
  json: Object.freeze({
    name: "json",
    binary: false,
    encodeSnapshot: json.encodeSnapshot,
    decodeSnapshot: json.decodeSnapshot,
    encodeInput: json.encodeInput,
    decodeInput: json.decodeInput,
  }),
});

export function codecFor(name) {
  return CODECS[name] ?? CODECS.bin;
}

/** Size of an encoded message in bytes (a JSON string here is ASCII: one byte per character). */
export function byteLength(data) {
  return typeof data === "string" ? data.length : data.byteLength;
}
