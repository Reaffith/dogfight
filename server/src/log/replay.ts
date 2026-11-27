import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

/** Replay ids are file names without .ndjson; nothing that could climb out of the log directory. */
export const REPLAY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function replayFile(dir: string, id: string): string | null {
  if (!REPLAY_ID.test(id) || id.includes("..")) return null;
  return join(dir, `${id}.ndjson`);
}

/**
 * Yields the parsed events of a match log one line at a time. The file is read as a stream:
 * memory use stays flat whether the log is 2 KB or 2 GB.
 */
export async function* readEvents(
  file: string,
  { signal }: { signal?: AbortSignal } = {},
): AsyncGenerator<unknown> {
  const lines = createInterface({
    input: createReadStream(file, { signal }),
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  for await (const line of lines) {
    if (line.trim()) {
      const event: unknown = JSON.parse(line);
      yield event;
    }
  }
}

/** Match logs in `dir`, newest first. */
export interface ReplayInfo {
  readonly id: string;
  readonly bytes: number;
  readonly modified: string;
}

/** Node's errors carry a `code` ("ENOENT", …); `unknown` from a catch has to be checked for it. */
export function errorCode(err: unknown): string | undefined {
  return err instanceof Error && "code" in err && typeof err.code === "string"
    ? err.code
    : undefined;
}

export async function listReplays(dir: string): Promise<ReplayInfo[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if (errorCode(err) === "ENOENT") return [];
    throw err;
  }
  const entries = await Promise.all(
    names
      .filter((n) => n.endsWith(".ndjson"))
      .map(async (n) => {
        const s = await stat(join(dir, n));
        return {
          id: n.slice(0, -".ndjson".length),
          bytes: s.size,
          modified: s.mtime.toISOString(),
        };
      }),
  );
  return entries.sort((a, b) => b.modified.localeCompare(a.modified));
}
