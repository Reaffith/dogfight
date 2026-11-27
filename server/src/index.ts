import { createServer, type Server } from "node:http";
import type { ServerConfig } from "./config.ts";
import { createHttpHandler } from "./http.ts";
import { createLogger, type Logger } from "./logger.ts";
import { RoomManager } from "./rooms.ts";
import { attachWebSockets, type Player, type ServerStats, type WebSocketLayer } from "./ws.ts";

export interface GameServer {
  readonly server: Server;
  readonly rooms: RoomManager<Player>;
  readonly ws: WebSocketLayer;
  readonly stats: ServerStats;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

/**
 * Builds and starts the game server: one node:http server for the client files and the JSON API,
 * with the WebSocket server attached to it on /ws. Returns a handle with `close()` for graceful
 * shutdown (used by main.js on SIGINT/SIGTERM and by the tests).
 */
export async function startServer(
  config: ServerConfig,
  { log = createLogger({ level: config.logLevel }) }: { log?: Logger } = {},
): Promise<GameServer> {
  const rooms = new RoomManager<Player>({
    maxRooms: config.maxRooms,
    maxPlayers: config.maxPlayers,
    logDir: config.logDir,
    log,
  }).seed();
  const stats: ServerStats = { connections: 0, dropped: 0 };
  let layer: WebSocketLayer | null = null;
  const server = createServer(
    createHttpHandler({
      config,
      rooms,
      log,
      stats,
      // the match belongs to the WebSocket layer (it sends the snapshots); the bots endpoint needs one
      matchFor: (room) => {
        if (!layer) throw new Error("WebSocket layer not attached yet");
        return layer.matchFor(room);
      },
    }),
  );
  server.on("clientError", (err, socket) => {
    log.debug("bad http request", { err });
    socket.destroy(); // malformed HTTP: drop the connection, don't crash
  });
  const ws = attachWebSockets(server, { config, rooms, log, stats });
  layer = ws;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  // a TCP server's address is an object; the string form is for pipes and Unix sockets
  const port = typeof address === "object" && address ? address.port : config.port;
  log.info("listening", {
    url: `http://localhost:${port}`,
    static: config.staticDir,
    logs: config.logDir,
  });

  let closing: Promise<void> | null = null;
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
        const stopped = new Promise<void>((r) => server.close(() => r()));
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
