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

export default defineConfig({
  plugins: [devFaultRoutes()],
  server: { proxy },
  preview: { proxy },
});
