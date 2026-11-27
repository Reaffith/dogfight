import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import type { ServerConfig } from "./config.ts";
import { createHttpHandler } from "./http.ts";
import { createLogger, type Logger } from "./logger.ts";
import { createMetrics, type Metrics } from "./metrics.ts";
import { RoomManager } from "./rooms.ts";
import { attachWebSockets, type Player, type ServerStats, type WebSocketLayer } from "./ws.ts";

export interface GameServer {
  readonly server: Server;
  readonly rooms: RoomManager<Player>;
  readonly ws: WebSocketLayer;
  readonly stats: ServerStats;
  readonly metrics: Metrics;
  readonly port: number;
  /** Can take players: listening, the client build is there, not shutting down (/ready). */
  ready(): boolean;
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
  const metrics = createMetrics({
    version: config.version,
    commit: config.commit,
    rooms: () => rooms.size,
    players: () => rooms.players,
    connections: () => stats.connections,
    matches: () => layer?.matches() ?? [],
  });
  // Readiness (Lab 8): the platform sends players here only while this is true
  const hasClient = existsSync(join(config.staticDir, "index.html"));
  let listening = false;
  let closing: Promise<void> | null = null;
  const ready = () => listening && hasClient && closing === null;
  const server = createServer(
    createHttpHandler({
      config,
      rooms,
      log,
      stats,
      metrics,
      ready,
      // the match belongs to the WebSocket layer (it sends the snapshots); the bots endpoint needs one
      matchFor: (room) => {
        if (!layer) throw new Error("WebSocket layer not attached yet");
        return layer.matchFor(room);
      },
    }),
  );
  server.on("clientError", (err, socket) => {
    log.debug("http.bad_request", { err });
    socket.destroy(); // malformed HTTP: drop the connection, don't crash
  });
  const ws = attachWebSockets(server, { config, rooms, log, stats, metrics });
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
  listening = true;
  log.info("server.listening", {
    url: `http://localhost:${port}`,
    static: config.staticDir,
    replays: config.logDir,
    version: config.version,
    commit: config.commit,
    client: hasClient,
  });

  return {
    server,
    rooms,
    ws,
    stats,
    metrics,
    port,
    ready,
    url: `http://localhost:${port}`,
    /**
     * Graceful shutdown (Lab 8): not ready any more; stop accepting connections; every WebSocket gets
     * "shutdown" and a close frame with 1001; flush every match log; close the remaining HTTP
     * connections. Idempotent.
     */
    close() {
      closing ??= (async () => {
        const stopped = new Promise<void>((r) => server.close(() => r()));
        server.closeIdleConnections();
        await ws.close();
        await rooms.closeAll();
        server.closeAllConnections();
        await stopped;
        metrics.close();
        log.info("server.closed");
      })();
      return closing;
    },
  };
}
