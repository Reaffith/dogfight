/**
 * A deliberately minimal server for tools/crash-demo.js — NOT the game server.
 *   node tools/crash-server.js           the two classic mistakes:
 *                                          no "error" listener on the sockets,
 *                                          an async handler with no try/catch
 *   node tools/crash-server.js --fixed   the same server with both fixed
 * WebSocket echo on /ws, GET /boom reads a file that does not exist.
 */
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";

const fixed = process.argv.includes("--fixed");
const log = (msg, fields = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...fields }));

const server = createServer(async (req, res) => {
  if (req.url !== "/boom") return res.writeHead(404).end();
  if (!fixed) {
    const data = await readFile("/no/such/replay.ndjson"); // rejects → nobody catches it
    return res.end(data);
  }
  try {
    res.end(await readFile("/no/such/replay.ndjson"));
  } catch (err) {
    log("request failed", { err: err.code });
    res.writeHead(500, { "content-type": "application/json" }).end('{"error":"internal error"}');
  }
});

const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (socket) => {
  if (fixed) socket.on("error", (err) => log("socket error", { err: err.message, code: err.code }));
  socket.on("message", (data) => socket.send(data));
  socket.on("close", (code) => log("socket closed", { code }));
});

server.listen(0, "127.0.0.1", () => log("listening", { port: server.address().port, fixed }));
