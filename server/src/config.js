import { isAbsolute, resolve } from "node:path";

/**
 * Configuration comes from the environment, never from code. Every value has a default, is parsed
 * and checked here, and the whole object is frozen. A bad value stops the server at start-up with
 * a list of every problem, instead of failing later in some handler.
 */
const SERVER_ROOT = resolve(import.meta.dirname, "..");

export const DEFAULTS = Object.freeze({
  PORT: "8080",
  HOST: "0.0.0.0",
  LOG_DIR: "logs",
  STATIC_DIR: "../client/dist",
  LOG_LEVEL: "info",
  MAX_ROOMS: "20",
  MAX_PLAYERS: "8",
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
});

export class ConfigError extends Error {
  constructor(problems) {
    super(`invalid configuration:\n  - ${problems.join("\n  - ")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

export function loadConfig(env = process.env, { root = SERVER_ROOT } = {}) {
  const problems = [];
  const raw = (name) => (env[name] === undefined || env[name] === "" ? DEFAULTS[name] : env[name]);
  const int = (name, min, max) => {
    const value = raw(name);
    const n = Number(value);
    if (!/^-?\d+$/.test(value) || n < min || n > max) {
      problems.push(`${name} must be an integer in [${min}, ${max}], got "${value}"`);
    }
    return n;
  };
  const bool = (name) => {
    const value = raw(name);
    if (!["0", "1", "true", "false"].includes(value))
      problems.push(`${name} must be 0/1/true/false, got "${value}"`);
    return value === "1" || value === "true";
  };
  const path = (name) => {
    const value = raw(name);
    return isAbsolute(value) ? value : resolve(root, value);
  };
  const oneOf = (name, values) => {
    const value = raw(name);
    if (!values.includes(value))
      problems.push(`${name} must be one of ${values.join(", ")}, got "${value}"`);
    return value;
  };

  const config = {
    port: int("PORT", 0, 65535),
    host: raw("HOST"),
    logDir: path("LOG_DIR"),
    staticDir: path("STATIC_DIR"),
    logLevel: oneOf("LOG_LEVEL", ["debug", "info", "warn", "error", "silent"]),
    maxRooms: int("MAX_ROOMS", 1, 1000),
    maxPlayers: int("MAX_PLAYERS", 1, 64),
    maxPayload: int("MAX_PAYLOAD", 256, 1 << 20),
    msgRate: int("MSG_RATE", 1, 1000),
    msgBurst: int("MSG_BURST", 1, 10000),
    inputRate: int("INPUT_RATE", 1, 1000),
    inputBurst: int("INPUT_BURST", 1, 10000),
    joinTimeoutMs: int("JOIN_TIMEOUT_MS", 50, 60000),
    heartbeatMs: int("HEARTBEAT_MS", 50, 600000),
    slowClientBytes: int("SLOW_CLIENT_BYTES", 1024, 1 << 26),
    demoEndpoints: bool("DEMO_ENDPOINTS"),
    devFaults: bool("DEV_FAULTS"),
  };
  if (config.msgBurst < config.msgRate) problems.push("MSG_BURST must be ≥ MSG_RATE");
  if (config.inputBurst < config.inputRate) problems.push("INPUT_BURST must be ≥ INPUT_RATE");
  if (problems.length) throw new ConfigError(problems);
  return Object.freeze(config);
}
