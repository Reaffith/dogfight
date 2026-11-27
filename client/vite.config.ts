import { execFileSync } from "node:child_process";
import { defineConfig, type Plugin, type ProxyOptions } from "vite";
import { devFaults } from "../server/src/dev-faults.ts";

/**
 * Development: Vite serves the client with hot reload and proxies the API and the WebSocket to the
 * Node server (npm run dev -w server, port 8080). Production: the Node server serves client/dist.
 * The Lab 3 fault-injection routes stay available in the dev and preview servers (and in the Node
 * server with DEV_FAULTS=1).
 */
const SERVER = process.env.DOGFIGHT_SERVER ?? "http://localhost:8080";

function devFaultRoutes(): Plugin {
  return {
    name: "dogfight-dev-faults",
    configureServer(server) {
      server.middlewares.use(devFaults("public"));
    },
    configurePreviewServer(server) {
      server.middlewares.use(devFaults("dist"));
    },
  };
}

const proxy: Record<string, string | ProxyOptions> = {
  "/api": SERVER,
  "/health": SERVER,
  "/ws": { target: SERVER.replace(/^http/, "ws"), ws: true },
};

/**
 * Lab 8: the version stamp. In the Docker build (no .git inside) GIT_SHA and APP_VERSION come in as
 * build arguments; on a laptop it is whatever commit is checked out.
 */
function gitSha(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short=7", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "dev";
  }
}
const BUILD = {
  version: process.env.APP_VERSION || "dev",
  commit: (process.env.GIT_SHA || gitSha()).slice(0, 7),
};

export default defineConfig({
  plugins: [devFaultRoutes()],
  define: { __BUILD__: JSON.stringify(BUILD) },
  server: { proxy },
  preview: { proxy },
});
