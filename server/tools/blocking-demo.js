/**
 * Lab 4, M4: what a 300 ms synchronous handler does to everyone else.
 *
 * Starts the server (DEMO_ENDPOINTS=1), puts two players in one room, and has Ann send a chat
 * message every 25 ms for 5 s; each message's round trip (send → her own copy of the broadcast) is
 * recorded, and Bo records when each message reached him. At 1.0, 2.5 and 4.0 s a third client
 * calls GET /api/slow?ms=300, which busy-waits on the server's only thread.
 *
 *   node tools/blocking-demo.js      → ../docs/lab-04/blocking.json
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

const MAIN = fileURLToPath(new URL("../src/main.js", import.meta.url));
const OUT = new URL("../../docs/lab-04/", import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(process.execPath, [MAIN], {
  env: {
    ...process.env,
    PORT: "0",
    HOST: "127.0.0.1",
    LOG_DIR: fileURLToPath(new URL("../logs/", import.meta.url)),
    DEMO_ENDPOINTS: "1",
    MSG_RATE: "200", // 40 messages/s is above the default limit of 10/s
    MSG_BURST: "200",
  },
  stdio: ["ignore", "pipe", "inherit"],
});
const port = await new Promise((resolve) =>
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (line.includes('"listening"')) resolve(new URL(JSON.parse(line).url).port);
  }),
);
const base = `http://127.0.0.1:${port}`;

async function player(name) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await once(socket, "open");
  socket.send(JSON.stringify({ v: 0, type: "join", room: "classic-1-1", name }));
  await new Promise((resolve) =>
    socket.on("message", (d) => JSON.parse(d).type === "welcome" && resolve()),
  );
  return socket;
}
const ann = await player("Ann");
const bo = await player("Bo");

const t0 = performance.now();
const now = () => performance.now() - t0;
const sent = new Map(); // seq -> send time
const samples = []; // { seq, sentAt, rtt, boAt }
ann.on("message", (d) => {
  const m = JSON.parse(d);
  if (m.type !== "chat") return;
  const seq = Number(m.text);
  samples.push({
    seq,
    sentAt: +sent.get(seq).toFixed(1),
    rtt: +(now() - sent.get(seq)).toFixed(1),
  });
});
const boAt = new Map();
bo.on("message", (d) => {
  const m = JSON.parse(d);
  if (m.type === "chat") boAt.set(Number(m.text), +now().toFixed(1));
});

const blocks = [];
for (const at of [1000, 2500, 4000]) {
  setTimeout(async () => {
    const start = now();
    const res = await fetch(`${base}/api/slow?ms=300`);
    await res.json();
    blocks.push({ requestedAt: +start.toFixed(1), answeredAt: +now().toFixed(1) });
  }, at);
}

let seq = 0;
while (now() < 5000) {
  seq += 1;
  sent.set(seq, now());
  ann.send(JSON.stringify({ v: 0, type: "chat", text: String(seq) }));
  await sleep(25);
}
await sleep(500);
const health = await (await fetch(`${base}/health`)).json();
ann.close();
bo.close();
child.kill("SIGTERM");
await once(child, "exit");

for (const s of samples) s.boAt = boAt.get(s.seq) ?? null;
samples.sort((a, b) => a.seq - b.seq);
const calm = samples.filter(
  (s) => !blocks.some((b) => s.sentAt > b.requestedAt - 30 && s.sentAt < b.answeredAt + 30),
);
const pct = (arr, p) => {
  const v = arr.map((s) => s.rtt).sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.floor((p / 100) * v.length))];
};
const result = {
  node: process.version,
  messages: samples.length,
  blocks,
  calm: { p50: pct(calm, 50), p99: pct(calm, 99), max: Math.max(...calm.map((s) => s.rtt)) },
  all: {
    p50: pct(samples, 50),
    p99: pct(samples, 99),
    max: Math.max(...samples.map((s) => s.rtt)),
  },
  eventLoopDelayMs: health.eventLoopDelayMs,
  samples,
};
mkdirSync(OUT, { recursive: true });
writeFileSync(new URL("blocking.json", OUT), `${JSON.stringify(result, null, 1)}\n`);
const { samples: _, ...summary } = result;
console.log(JSON.stringify(summary, null, 1));
