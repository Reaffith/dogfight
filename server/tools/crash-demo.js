/**
 * Lab 4, M4: why an "error" event without a listener, or a rejected promise nobody awaits, takes the
 * whole server down — and every other player with it.
 *
 * Scenario A/B: tools/crash-server.js without the fixes. A bystander ("Ann") is connected and
 * echoing; then one bad client sends an unmasked frame (A) or someone requests /boom (B).
 * Scenario C: the same attacks against crash-server.js --fixed.
 * Scenario D: the unmasked frame against the real game server (src/main.js).
 *
 *   node tools/crash-demo.js      → ../docs/lab-04/crash.json (+ the log excerpts on stdout)
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const OUT = new URL("../../docs/lab-04/", import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROOT = fileURLToPath(new URL("../../", import.meta.url)); // paths in the excerpts become repo-relative
const tidy = (line) => line.replaceAll(`file://${ROOT}`, "").replaceAll(ROOT, "");

async function start(args, env = {}) {
  const child = spawn(process.execPath, args, {
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", LOG_DIR: here("../logs/"), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out = [];
  let err = "";
  child.stderr.on("data", (d) => {
    err += d;
  });
  const exited = once(child, "exit").then(([code, signal]) => ({ code, signal }));
  const port = await new Promise((resolve) =>
    createInterface({ input: child.stdout }).on("line", (line) => {
      out.push(line);
      const m = JSON.parse(line);
      if (m.msg === "listening") resolve(m.port ?? new URL(m.url).port);
    }),
  );
  return { child, port, out, stderr: () => err, exited };
}

/** A connected client that records how its connection ended. */
async function client(port, join) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  socket.on("error", () => {});
  const closed = once(socket, "close").then(([code]) => code);
  await once(socket, "open");
  if (join) {
    socket.send(JSON.stringify({ v: 0, type: "join", room: "classic-1-1", name: join }));
    await once(socket, "message");
  }
  return { socket, closed };
}

/** Echo / chat round trip: does the bystander still get answers? */
async function stillServed(c, join) {
  if (c.socket.readyState !== WebSocket.OPEN) return false;
  const reply = new Promise((resolve) => {
    const onMessage = (d) => {
      const text = join ? JSON.parse(d).text : d.toString();
      if (text === "still there?") resolve(true);
    };
    c.socket.on("message", onMessage);
    setTimeout(() => resolve(false), 500);
  });
  c.socket.send(
    join ? JSON.stringify({ v: 0, type: "chat", text: "still there?" }) : "still there?",
  );
  return reply;
}

async function unmaskedFrame(port) {
  const bad = await client(port);
  // Clients must mask every frame (RFC 6455 §5.3). Write one unmasked text frame "hi" by hand.
  bad.socket._socket.write(Buffer.from([0x81, 0x02, 0x68, 0x69]));
  return bad.closed;
}

const results = [];
async function scenario(name, args, attack, { join = null, env } = {}) {
  const srv = await start(args, env);
  const ann = await client(srv.port, join);
  const before = await stillServed(ann, join);
  const attacker = await attack(srv.port);
  await sleep(200);
  const after = await stillServed(ann, join);
  const exit = await Promise.race([srv.exited, sleep(300).then(() => null)]);
  const annClose = ann.socket.readyState === WebSocket.OPEN ? "still open" : await ann.closed;
  if (!exit) {
    srv.child.kill("SIGTERM");
    await srv.exited;
  }
  const r = {
    name,
    serverCrashed: exit !== null && exit.code !== 0,
    exitCode: exit?.code ?? null,
    attacker,
    bystanderServedBefore: before,
    bystanderServedAfter: after,
    bystanderClose: annClose,
    stdout: srv.out.map(tidy),
    stderr: srv.stderr().trim().split("\n").slice(0, 14).map(tidy),
  };
  results.push(r);
  console.log(`\n=== ${name}`);
  console.log(JSON.stringify({ ...r, stdout: undefined, stderr: undefined }));
  for (const line of [...r.stdout, ...r.stderr]) console.log(`  | ${line}`);
}

const boom = async (port) =>
  (await fetch(`http://127.0.0.1:${port}/boom`).catch((e) => e)).status ?? "connection reset";

await scenario("A: no error listener + unmasked frame", [here("crash-server.js")], unmaskedFrame);
await scenario("B: async handler without try/catch + GET /boom", [here("crash-server.js")], boom);
await scenario("C1: fixed + unmasked frame", [here("crash-server.js"), "--fixed"], unmaskedFrame);
await scenario("C2: fixed + GET /boom", [here("crash-server.js"), "--fixed"], boom);
await scenario("D: the game server + unmasked frame", [here("../src/main.js")], unmaskedFrame, {
  join: "Ann",
});

mkdirSync(OUT, { recursive: true });
writeFileSync(
  new URL("crash.json", OUT),
  `${JSON.stringify({ node: process.version, results }, null, 1)}\n`,
);
