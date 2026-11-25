import { createServer } from "node:http";
import { createHttpHandler } from "./http.js";
import { createLogger } from "./logger.js";
import { RoomManager } from "./rooms.js";
import { attachWebSockets } from "./ws.js";

/**
 * Builds and starts the game server: one node:http server for the client files and the JSON API,
 * with the WebSocket server attached to it on /ws. Returns a handle with `close()` for graceful
 * shutdown (used by main.js on SIGINT/SIGTERM and by the tests).
 */
export async function startServer(config, { log = createLogger({ level: config.logLevel }) } = {}) {
  const rooms = new RoomManager({
    maxRooms: config.maxRooms,
    maxPlayers: config.maxPlayers,
    logDir: config.logDir,
    log,
  }).seed();
  const stats = {};
  const server = createServer(createHttpHandler({ config, rooms, log, stats }));
  server.on("clientError", (err, socket) => {
    log.debug("bad http request", { err });
    socket.destroy(); // malformed HTTP: drop the connection, don't crash
  });
  const ws = attachWebSockets(server, { config, rooms, log, stats });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address();
  log.info("listening", {
    url: `http://localhost:${port}`,
    static: config.staticDir,
    logs: config.logDir,
  });

  let closing = null;
  return {
    server,
    rooms,
    ws,
    stats,
    port,
    url: `http://localhost:${port}`,
    /**
     * Stop accepting connections, say goodbye (1001) to every WebSocket, flush every match log,
     * close the remaining HTTP connections. Idempotent.
     */
    close() {
      closing ??= (async () => {
        const stopped = new Promise((r) => server.close(r));
        server.closeIdleConnections();
        await ws.close();
        await rooms.closeAll();
        server.closeAllConnections();
        await stopped;
        log.info("server closed");
      })();
      return closing;
    },
  };
}
