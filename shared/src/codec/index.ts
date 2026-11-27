import type { CodecName } from "../protocol/constants.ts";
import type { InputFrame, Snapshot } from "../protocol/protocol.ts";
import * as binary from "./binary.ts";
import * as json from "./json.ts";

export { BINARY_VERSION, FRAME, SIZE, snapshotSize } from "./binary.ts";
export { CodecError } from "./errors.ts";

/**
 * One interface, two implementations, chosen per connection (?codec=json|bin). `W` is what goes
 * on the wire. Decoders take `unknown`: they are the validators of what arrives.
 */
interface CodecOf<N extends CodecName, W extends string | Uint8Array<ArrayBuffer>> {
  readonly name: N;
  readonly binary: W extends string ? false : true;
  encodeSnapshot(msg: Snapshot): W;
  decodeSnapshot(data: unknown): Snapshot;
  encodeInput(frame: Pick<InputFrame, "seq" | "inputs">): W;
  decodeInput(data: unknown): InputFrame;
}
export type BinaryCodec = CodecOf<"bin", Uint8Array<ArrayBuffer>>;
export type JsonCodec = CodecOf<"json", string>;
/** A discriminated union: `if (codec.name === "bin")` makes encodeSnapshot return bytes. */
export type Codec = BinaryCodec | JsonCodec;

export const CODECS: Readonly<{ bin: BinaryCodec; json: JsonCodec }> = Object.freeze({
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

export function codecFor(name: string | null | undefined): Codec {
  return name === "json" ? CODECS.json : CODECS.bin;
}

/** Size of an encoded message in bytes (a JSON string here is ASCII: one byte per character). */
export function byteLength(data: string | Uint8Array): number {
  return typeof data === "string" ? data.length : data.byteLength;
}
