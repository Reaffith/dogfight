import { isAbsolute, resolve } from "node:path";
import { z } from "zod";

/**
 * Configuration comes from the environment, never from code. Every variable has a default, is
 * parsed by a zod schema (Lab 6: the environment is a boundary like the network — strings in,
 * typed values out) and the result is frozen. A bad value stops the server at start-up with a list
 * of every problem, instead of failing later in some handler.
 */
const SERVER_ROOT = resolve(import.meta.dirname, "..");

export const DEFAULTS = Object.freeze({
  PORT: "8080",
  HOST: "0.0.0.0",
  LOG_DIR: "logs",
  STATIC_DIR: "../client/dist",
  LOG_LEVEL: "info",
  MAX_ROOMS: "20",
  MAX_PLAYERS_PER_ROOM: "8",
  MAX_PAYLOAD: "4096",
  MSG_RATE: "10",
  MSG_BURST: "20",
  INPUT_RATE: "45", // inputs come at 30/s; the bucket allows for jitter
  INPUT_BURST: "90",
  JOIN_TIMEOUT_MS: "5000",
  HEARTBEAT_MS: "15000",
  SLOW_CLIENT_BYTES: "65536",
  DEMO_ENDPOINTS: "0",
  DEV_FAULTS: "0",
  // Lab 8: production
  ALLOWED_ORIGINS: "", // comma-separated; the page's own origin is always allowed; "*" = any
  MAX_CONNECTIONS_PER_IP: "20",
  HANDSHAKES_PER_IP_PER_S: "5",
  HANDSHAKE_BURST: "20",
  TRUST_PROXY: "0", // 1 = take the client's IP from Fly-Client-IP / X-Forwarded-For (behind a proxy)
  SHUTDOWN_GRACE_MS: "3000", // after SIGTERM: how long clients get to close before they are cut off
  APP_VERSION: "dev", // set at build time (the git tag)
  GIT_SHA: "dev", // set at build time
});
type EnvName = keyof typeof DEFAULTS;

export const LOG_LEVELS = ["debug", "info", "warn", "error", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`invalid configuration:\n  - ${problems.join("\n  - ")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

/** One origin, as the browser sends it in the Origin header: scheme://host[:port], nothing else. */
const origins = z.string().transform((value, ctx) => {
  const list = value
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const o of list) {
    if (o === "*") {
      out.push(o);
      continue;
    }
    let url: URL | null = null;
    try {
      url = new URL(o);
    } catch {
      url = null;
    }
    if (!url || url.origin !== o || !/^https?:$/.test(url.protocol)) {
      ctx.issues.push({
        code: "custom",
        input: value,
        message: `must be a comma-separated list of origins like https://game.example.com, got "${o}"`,
      });
      return z.NEVER;
    }
    out.push(url.origin);
  }
  return out;
});

/** A label for the version stamp: no spaces or quotes (it goes into a metric label and the HUD). */
const label = z.string().regex(/^[\w.+/-]{1,64}$/, "must be 1..64 characters of [A-Za-z0-9_.+/-]");

/** An integer variable in [min, max]; the message names the value it got. */
const int = (min: number, max: number) =>
  z.string().transform((value, ctx) => {
    const n = Number(value);
    if (!/^-?\d+$/.test(value) || n < min || n > max) {
      ctx.issues.push({
        code: "custom",
        input: value,
        message: `must be an integer in [${min}, ${max}], got "${value}"`,
      });
      return z.NEVER;
    }
    return n;
  });

const bool = z.string().transform((value, ctx) => {
  if (!["0", "1", "true", "false"].includes(value)) {
    ctx.issues.push({
      code: "custom",
      input: value,
      message: `must be 0/1/true/false, got "${value}"`,
    });
    return z.NEVER;
  }
  return value === "1" || value === "true";
});

const level = z.string().transform((value, ctx): LogLevel => {
  const found = LOG_LEVELS.find((l) => l === value);
  if (found) return found;
  ctx.issues.push({
    code: "custom",
    input: value,
    message: `must be one of ${LOG_LEVELS.join(", ")}, got "${value}"`,
  });
  return z.NEVER;
});

function schema(root: string) {
  const path = z.string().transform((value) => (isAbsolute(value) ? value : resolve(root, value)));
  return z
    .object({
      PORT: int(0, 65535),
      HOST: z.string(),
      LOG_DIR: path,
      STATIC_DIR: path,
      LOG_LEVEL: level,
      MAX_ROOMS: int(1, 1000),
      MAX_PLAYERS_PER_ROOM: int(1, 64),
      MAX_PAYLOAD: int(256, 1 << 20),
      MSG_RATE: int(1, 1000),
      MSG_BURST: int(1, 10000),
      INPUT_RATE: int(1, 1000),
      INPUT_BURST: int(1, 10000),
      JOIN_TIMEOUT_MS: int(50, 60000),
      HEARTBEAT_MS: int(50, 600000),
      SLOW_CLIENT_BYTES: int(1024, 1 << 26),
      DEMO_ENDPOINTS: bool,
      DEV_FAULTS: bool,
      ALLOWED_ORIGINS: origins,
      MAX_CONNECTIONS_PER_IP: int(1, 100000),
      HANDSHAKES_PER_IP_PER_S: int(1, 100000),
      HANDSHAKE_BURST: int(1, 100000),
      TRUST_PROXY: bool,
      SHUTDOWN_GRACE_MS: int(0, 8000),
      APP_VERSION: label,
      GIT_SHA: label,
    } satisfies Record<EnvName, z.ZodType>)
    .superRefine((env, ctx) => {
      if (env.MSG_BURST < env.MSG_RATE)
        ctx.addIssue({ code: "custom", path: ["MSG_BURST"], message: "must be ≥ MSG_RATE" });
      if (env.INPUT_BURST < env.INPUT_RATE)
        ctx.addIssue({ code: "custom", path: ["INPUT_BURST"], message: "must be ≥ INPUT_RATE" });
      if (env.HANDSHAKE_BURST < env.HANDSHAKES_PER_IP_PER_S)
        ctx.addIssue({
          code: "custom",
          path: ["HANDSHAKE_BURST"],
          message: "must be ≥ HANDSHAKES_PER_IP_PER_S",
        });
    })
    .transform((env) => ({
      port: env.PORT,
      host: env.HOST,
      logDir: env.LOG_DIR,
      staticDir: env.STATIC_DIR,
      logLevel: env.LOG_LEVEL,
      maxRooms: env.MAX_ROOMS,
      maxPlayers: env.MAX_PLAYERS_PER_ROOM,
      maxPayload: env.MAX_PAYLOAD,
      msgRate: env.MSG_RATE,
      msgBurst: env.MSG_BURST,
      inputRate: env.INPUT_RATE,
      inputBurst: env.INPUT_BURST,
      joinTimeoutMs: env.JOIN_TIMEOUT_MS,
      heartbeatMs: env.HEARTBEAT_MS,
      slowClientBytes: env.SLOW_CLIENT_BYTES,
      demoEndpoints: env.DEMO_ENDPOINTS,
      devFaults: env.DEV_FAULTS,
      allowedOrigins: env.ALLOWED_ORIGINS,
      maxConnectionsPerIp: env.MAX_CONNECTIONS_PER_IP,
      handshakeRate: env.HANDSHAKES_PER_IP_PER_S,
      handshakeBurst: env.HANDSHAKE_BURST,
      trustProxy: env.TRUST_PROXY,
      shutdownGraceMs: env.SHUTDOWN_GRACE_MS,
      version: env.APP_VERSION,
      commit: env.GIT_SHA.slice(0, 7), // a full SHA from CI, shown short like `git rev-parse --short`
    }));
}

/** The server's configuration: the type is inferred from the schema that produces it. */
export type ServerConfig = Readonly<z.output<ReturnType<typeof schema>>>;

export function loadConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  { root = SERVER_ROOT }: { root?: string } = {},
): ServerConfig {
  // unset and empty both mean "the default"
  const raw: Record<string, string> = {};
  for (const [name, fallback] of Object.entries(DEFAULTS)) {
    const value = env[name];
    raw[name] = value === undefined || value === "" ? fallback : value;
  }
  const parsed = schema(root).safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`),
    );
  }
  return Object.freeze(parsed.data);
}
