import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Logger } from "../logger.ts";

/** Object-mode in, text out: one JSON object per line (NDJSON). */
export class NdjsonEncoder extends Transform {
  constructor() {
    super({ writableObjectMode: true });
  }

  override _transform(
    event: unknown,
    _encoding: BufferEncoding,
    callback: TransformCallback,
  ): void {
    try {
      callback(null, `${JSON.stringify(event)}\n`);
    } catch (err) {
      // e.g. a circular object: the pipeline fails and reports it
      callback(err instanceof Error ? err : new Error(String(err)));
    }
  }
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

export interface MatchLog {
  readonly file: string;
  write(event: unknown): void;
  close(): Promise<void>;
}

/**
 * Opens LOG_DIR/<room>-<timestamp>.ndjson and returns { file, write(event), close() }.
 *
 * events → PassThrough (object mode) → NdjsonEncoder → fs.WriteStream, joined by pipeline(), which
 * handles backpressure between the stages and destroys all of them if one fails.
 *
 * Why a PassThrough and not Readable.from(events.on(room, "event")): close() must flush every event
 * already emitted. `source.end()` lets the queue drain through the pipeline; aborting an events.on()
 * iterator would drop whatever it had queued. If the disk is slower than the room, `write()` returns
 * false and the PassThrough buffers — fine for a few events per second; a firehose would need to
 * respect that return value.
 */
export function openMatchLog(
  roomId: string,
  dir: string,
  { log }: { log?: Logger | undefined } = {},
): MatchLog {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${roomId}-${stamp()}.ndjson`);
  const source = new PassThrough({ objectMode: true });
  const done = pipeline(source, new NdjsonEncoder(), createWriteStream(file)).catch(
    (err: unknown) => {
      log?.error("match log failed", { file, err });
    },
  );
  log?.info("match log opened", { file });
  let closed = false;
  return {
    file,
    write(event) {
      if (!closed) source.write(event);
    },
    async close() {
      if (closed) return done;
      closed = true;
      source.end();
      await done;
      log?.info("match log closed", { file });
    },
  };
}
