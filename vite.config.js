import { defineConfig } from "vite";
import { devFaults } from "./server/dev-faults.js";
import { roomsMiddleware } from "./server/rooms.js";

/** Lab 3: the rooms API and the fault-injection routes, mounted in both the dev and preview servers. */
function dogfightApi() {
  return {
    name: "dogfight-api",
    configureServer(server) {
      server.middlewares.use(roomsMiddleware);
      server.middlewares.use(devFaults("public"));
    },
    configurePreviewServer(server) {
      server.middlewares.use(roomsMiddleware);
      server.middlewares.use(devFaults("dist"));
    },
  };
}

export default defineConfig({
  plugins: [dogfightApi()],
});
