import type { Writable } from "node:stream";
import type { LogLevel } from "./config.ts";

/** Structured log lines (one JSON object per line) to a writable stream — stdout by default. */
const LEVELS: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

export type LogFields = Readonly<Record<string, unknown>>;
type LogFn = (msg: string, fields?: LogFields) => void;

export interface Logger {
  readonly debug: LogFn;
  readonly info: LogFn;
  readonly warn: LogFn;
  readonly error: LogFn;
  child(fields: LogFields): Logger;
}

/** An Error as plain data (JSON.stringify of an Error is "{}"); anything else as it is. */
export function serializeError(err: unknown): unknown {
  return err instanceof Error ? { name: err.name, message: err.message } : err;
}

export function createLogger({
  level = "info",
  stream = process.stdout,
  base = {},
}: {
  level?: LogLevel;
  stream?: Pick<Writable, "write">;
  base?: LogFields;
} = {}): Logger {
  const min = LEVELS[level];
  const write = (lvl: Exclude<LogLevel, "silent">, msg: string, fields?: LogFields) => {
    if (LEVELS[lvl] < min) return;
    const line: Record<string, unknown> = {
      t: new Date().toISOString(),
      level: lvl,
      msg,
      ...base,
      ...fields,
    };
    if (fields && "err" in fields) line.err = serializeError(fields.err);
    stream.write(`${JSON.stringify(line)}\n`);
  };
  return {
    debug: (msg, fields) => write("debug", msg, fields),
    info: (msg, fields) => write("info", msg, fields),
    warn: (msg, fields) => write("warn", msg, fields),
    error: (msg, fields) => write("error", msg, fields),
    child: (fields) => createLogger({ level, stream, base: { ...base, ...fields } }),
  };
}

export const silentLogger: Logger = createLogger({ level: "silent" });
