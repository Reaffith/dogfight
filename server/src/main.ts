import { performance } from "node:perf_hooks";
import { collectDefaultMetrics } from "prom-client";
import { ConfigError, loadConfig, type ServerConfig } from "./config.ts";
import { startServer } from "./index.ts";
import { createLogger } from "./logger.ts";

/**
 * Process entry point: configuration from the environment, signals, exit codes. In the container
 * this file is the command itself — CMD ["node", "server/src/main.ts"] — so SIGTERM from
 * `docker stop` (or the platform) reaches this process, not an npm or a shell in between.
 *   npm start -w server                    locally: serves client/dist
 *   node --env-file=.env src/main.ts       with a .env file (see .env.example)
 */
let config: ServerConfig;
try {
  config = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(err.message);
    process.exit(2);
  }
  throw err;
}

/** Whatever happens, the process is gone this long after SIGTERM (platforms SIGKILL at ~10 s). */
const SHUTDOWN_DEADLINE_MS = 9000;

const log = createLogger({ level: config.logLevel });
const app = await startServer(config, { log });
// process-wide metrics (CPU, file descriptors, heap spaces, GC) next to the game's own
collectDefaultMetrics({ register: app.metrics.register, prefix: "dogfight_process_" });

let stopping = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) {
    log.warn("server.second_signal", { signal });
    await log.flush();
    process.exit(1);
  }
  stopping = true;
  const t0 = performance.now();
  log.info("server.shutdown", { signal, players: app.rooms.players });
  const deadline = setTimeout(() => {
    log.error("server.shutdown_timeout", { ms: SHUTDOWN_DEADLINE_MS });
    void log.flush().finally(() => process.exit(1));
  }, SHUTDOWN_DEADLINE_MS);
  deadline.unref();
  // 1. not ready, no new connections; 2. "shutdown" + 1001 to every client, a grace period for
  // their close frames; 3. match logs flushed to disk; 4. our own log lines flushed; 5. exit 0
  await app.close();
  log.info("server.bye", { ms: Math.round(performance.now() - t0) });
  await log.flush();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

// Crash on unknowns. This is the last line of defence, not the fix: the fix is an "error" listener
// on every emitter and a try/catch around every async handler. If something still escapes, the
// process state is unknown — log it with its stack, give the clients their close frames if that
// still works, and exit non-zero so the supervisor (Docker, the platform) starts a clean process.
// Never an empty handler "to stay up".
for (const event of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(event, (err: unknown) => {
    log.fatal("process.crash", { event, err });
    process.exitCode = 1;
    const timer = setTimeout(() => process.exit(1), 3000);
    timer.unref();
    void app
      .close()
      .catch(() => {})
      .finally(() => void log.flush().finally(() => process.exit(1)));
  });
}
