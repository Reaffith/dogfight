import { PROTOCOL_VERSION } from "../protocol/constants.ts";
import {
  type InputFrame,
  parseClientMessage,
  parseSnapshotJson,
  type Snapshot,
} from "../protocol/protocol.ts";
import { CodecError } from "./errors.ts";

/**
 * The JSON codec: the same messages as codec/binary.ts, as text. Kept behind ?codec=json for the
 * comparison table — it carries full float64 precision and every field name, every tick.
 * Decoding is parsing: the zod schema from protocol.ts checks every field (Lab 6).
 */

export function encodeSnapshot(msg: Snapshot): string {
  return JSON.stringify({ v: PROTOCOL_VERSION, ...msg });
}

export function decodeSnapshot(data: unknown): Snapshot {
  if (typeof data !== "string") throw new CodecError("not text");
  const parsed = parseSnapshotJson(data);
  if (!parsed.ok) throw new CodecError(`snapshot: ${parsed.reason}`);
  return parsed.msg;
}

export function encodeInput({ seq, inputs }: Pick<InputFrame, "seq" | "inputs">): string {
  return JSON.stringify({ v: PROTOCOL_VERSION, type: "input", seq, inputs });
}

export function decodeInput(data: unknown): InputFrame {
  if (typeof data !== "string") throw new CodecError("not text");
  const parsed = parseClientMessage(data);
  if (!parsed.ok) throw new CodecError(`input: ${parsed.reason}`);
  if (parsed.msg.type !== "input") throw new CodecError(`not an input: ${parsed.msg.type}`);
  return parsed.msg;
}
