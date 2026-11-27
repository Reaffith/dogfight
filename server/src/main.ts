import { ConfigError, loadConfig, type ServerConfig } from "./config.ts";
import { startServer } from "./index.ts";
import { createLogger } from "./logger.ts";

/**
 * Process entry point: configuration from the environment, signals, exit codes.
 *   npm start -w server                    production: serves client/dist
 *   node --env-file=.env src/main.js       with a .env file (see .env.example)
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

const log = createLogger({ level: config.logLevel });
const app = await startServer(config, { log });

let stopping = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) {
    log.warn("second signal, exiting immediately", { signal });
    process.exit(1);
  }
  stopping = true;
  log.info("shutting down", { signal });
  await app.close();
  log.info("bye");
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

// Last line of defence, not the fix: the fix is an "error" listener on every emitter and a
// try/catch around every async handler. If something still escapes, the process state is unknown
// — log it, close what can be closed, and exit non-zero so the supervisor (Docker, Lab 8) restarts it.
for (const event of ["uncaughtException", "unhandledRejection"]) {
  process.on(event, (err: unknown) => {
    log.error(event, { err });
    process.exitCode = 1;
    const timer = setTimeout(() => process.exit(1), 3000);
    timer.unref();
    void app.close().finally(() => process.exit(1));
  });
}
