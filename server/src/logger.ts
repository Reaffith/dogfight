import { pino } from "pino";
import type { LogLevel } from "./config.ts";

/**
 * Structured logs: one JSON object per line on stdout (Lab 8: pino). The platform collects stdout;
 * the server never writes its logs to files of its own (the match logs are data, not logs).
 *
 * The call shape stays the one the code has used since Lab 4 — `log.info("room.created", { roomId })`
 * — an event name and fields, never prose with values glued in. Every line has `level`, `time`
 * (ISO), `msg` and the fields; errors go under `err` with their stack. Fields that could carry a
 * secret are redacted before the line is written, wherever they appear.
 */
export type LogFields = Readonly<Record<string, unknown>>;
type LogFn = (msg: string, fields?: LogFields) => void;

export interface Logger {
  readonly debug: LogFn;
  readonly info: LogFn;
  readonly warn: LogFn;
  readonly error: LogFn;
  /** Unrecoverable: the process is about to exit. */
  readonly fatal: LogFn;
  child(fields: LogFields): Logger;
  /** Writes out whatever is buffered (before process.exit). */
  flush(): Promise<void>;
}

/** Keys that never reach a log line, at any depth pino can address. */
export const REDACT = [
  "password",
  "token",
  "secret",
  "apiKey",
  "authorization",
  "cookie",
  "*.password",
  "*.token",
  "*.secret",
  "*.apiKey",
  "*.authorization",
  "*.cookie",
  "headers.authorization",
  "headers.cookie",
  "req.headers.authorization",
  "req.headers.cookie",
];

/** An Error as plain data with its stack (JSON.stringify of an Error is "{}"); anything else as it is. */
export function serializeError(err: unknown): unknown {
  return err instanceof Error ? pino.stdSerializers.err(err) : err;
}

interface Destination {
  write(line: string): unknown;
}

function wrap(p: pino.Logger): Logger {
  const at =
    (lvl: "debug" | "info" | "warn" | "error" | "fatal"): LogFn =>
    (msg, fields) => {
      if (fields) p[lvl](fields, msg);
      else p[lvl](msg);
    };
  return {
    debug: at("debug"),
    info: at("info"),
    warn: at("warn"),
    error: at("error"),
    fatal: at("fatal"),
    child: (fields) => wrap(p.child(fields)),
    flush: () => new Promise<void>((resolve) => p.flush(() => resolve())),
  };
}

export function createLogger({
  level = "info",
  stream,
  base = {},
}: {
  level?: LogLevel;
  /** Where the lines go: stdout (asynchronously, flushed on exit) unless a test passes its own. */
  stream?: Destination;
  base?: LogFields;
} = {}): Logger {
  const destination = stream ?? pino.destination({ dest: 1, sync: false, minLength: 0 });
  const p = pino(
    {
      level,
      base: { ...base },
      timestamp: pino.stdTimeFunctions.isoTime,
      messageKey: "msg",
      errorKey: "err",
      formatters: { level: (label) => ({ level: label }) },
      serializers: { err: pino.stdSerializers.err },
      redact: { paths: REDACT, censor: "[redacted]" },
    },
    destination,
  );
  return wrap(p);
}

export const silentLogger: Logger = createLogger({ level: "silent", stream: { write: () => {} } });
