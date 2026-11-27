/**
 * Lab 7, M4: the Web Worker experiment — snapshot decoding off the main thread (?worker=decode).
 * The main thread transfers each binary frame here (zero-copy: it loses the buffer), the worker
 * decodes it and posts the snapshot back — which the browser structured-clones, and deserialises
 * on the main thread. Whether that is cheaper than decoding there is what the experiment measures.
 */
import { decodeSnapshot } from "@dogfight/shared/codec/binary.ts";
import { CodecError } from "@dogfight/shared/codec/errors.ts";

/** The worker's global scope, as much of it as this file uses (the project's lib is "dom"). */
interface WorkerScope {
  postMessage(message: unknown): void;
  onmessage: ((e: MessageEvent<unknown>) => void) | null;
}
declare const self: WorkerScope;

self.onmessage = (e) => {
  try {
    self.postMessage({ ok: true, snapshot: decodeSnapshot(e.data) });
  } catch (err) {
    self.postMessage({ ok: false, reason: err instanceof CodecError ? err.message : String(err) });
  }
};
