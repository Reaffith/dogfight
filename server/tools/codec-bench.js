/**
 * Lab 5, M4: JSON vs the binary DataView codec, measured.
 *
 * 1. Live: a fresh server process, 4 headless players in one room (Classic arena) sending inputs
 *    at 30 Hz (turning, thrusting, firing), 12 s per codec. Each client counts bytes in and out.
 * 2. Same data: the snapshots one client received in the binary run are re-encoded with both
 *    codecs, so bytes/snapshot and encode+decode time are compared on identical messages.
 *
 *   node tools/codec-bench.js        → ../docs/lab-05/codec.json
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { CODECS } from "@dogfight/shared/codec/index.js";
import { PROTOCOL_VERSION } from "@dogfight/shared/protocol/protocol.js";
import { WebSocket } from "ws";

const MAIN = fileURLToPath(new URL("../src/main.js", import.meta.url));
const OUT = new URL("../../docs/lab-05/", import.meta.url);
const SECONDS = 12;
const PLAYERS = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  const child = spawn(process.execPath, [MAIN], {
    env: {
      ...process.env,
      PORT: "0",
      HOST: "127.0.0.1",
      LOG_DIR: fileURLToPath(new URL("../logs/", import.meta.url)),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const port = await new Promise((resolve) =>
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (line.includes('"listening"')) resolve(new URL(JSON.parse(line).url).port);
    }),
  );
  return { child, port };
}

async function player(port, codecName, i, record) {
  const codec = CODECS[codecName];
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?codec=${codecName}`);
  socket.binaryType = "arraybuffer";
  const c = { bytesIn: 0, bytesOut: 0, snapshots: 0, snapshotBytes: 0, decodeUs: [], joinedAt: 0 };
  socket.on("message", (data, isBinary) => {
    const size = isBinary ? data.byteLength : data.length;
    c.bytesIn += size;
    if (!isBinary && !data.toString().includes('"snapshot"')) return;
    const t0 = performance.now();
    const msg = codec.decodeSnapshot(isBinary ? data : data.toString());
    c.decodeUs.push((performance.now() - t0) * 1000);
    c.snapshots += 1;
    c.snapshotBytes += size;
    if (record) record.push(msg);
  });
  await once(socket, "open");
  socket.send(
    JSON.stringify({ v: PROTOCOL_VERSION, type: "join", room: "classic-1-1", name: `bot${i}` }),
  );
  let seq = 0;
  const pending = [];
  const timer = setInterval(() => {
    seq += 1;
    const t = seq + i * 17;
    pending.push({
      turn: [-1, 0, 1, 0][(t >> 4) & 3],
      thrust: t % 40 < 28,
      brake: false,
      fire: t % 6 === 0,
    });
    if (pending.length > 3) pending.shift(); // ~RTT on localhost: keep 3 unacknowledged
    const frame = codec.encodeInput({ seq: seq - pending.length + 1, inputs: pending });
    c.bytesOut += typeof frame === "string" ? frame.length : frame.byteLength;
    socket.send(frame);
  }, 1000 / 30);
  return { socket, c, stop: () => clearInterval(timer) };
}

async function live(codecName) {
  const { child, port } = await startServer();
  const record = codecName === "bin" ? [] : null;
  const players = [];
  for (let i = 0; i < PLAYERS; i++)
    players.push(await player(port, codecName, i, i === 0 ? record : null));
  await sleep(2000); // warm-up: everyone joined, JIT warm
  const start = players.map((p) => ({ ...p.c, decodeUs: p.c.decodeUs.length }));
  await sleep(SECONDS * 1000);
  const stats = (await (await fetch(`http://127.0.0.1:${port}/api/stats`)).json()).matches[0];
  const per = players.map((p, i) => ({
    downKBs: (p.c.bytesIn - start[i].bytesIn) / SECONDS / 1024,
    upKBs: (p.c.bytesOut - start[i].bytesOut) / SECONDS / 1024,
    snapshots: p.c.snapshots - start[i].snapshots,
    bytesPerSnapshot:
      (p.c.snapshotBytes - start[i].snapshotBytes) / (p.c.snapshots - start[i].snapshots),
    decodeUs: p.c.decodeUs.slice(start[i].decodeUs),
  }));
  for (const p of players) {
    p.stop();
    p.socket.close();
  }
  child.kill("SIGTERM");
  await once(child, "exit");
  const avg = (k) => per.reduce((a, p) => a + p[k], 0) / per.length;
  const decode = per.flatMap((p) => p.decodeUs).sort((a, b) => a - b);
  return {
    codec: codecName,
    players: PLAYERS,
    seconds: SECONDS,
    downKBs: +avg("downKBs").toFixed(2),
    upKBs: +avg("upKBs").toFixed(3),
    bytesPerSnapshot: Math.round(avg("bytesPerSnapshot")),
    snapshotsPerSec: +(avg("snapshots") / SECONDS).toFixed(1),
    clientDecodeUsP50: +decode[Math.floor(decode.length / 2)].toFixed(1),
    server: {
      tickMs: stats.tickMs,
      jitterMs: stats.jitterMs,
      encodeUs: stats.encodeUs[codecName],
      entities: stats.entities,
      overruns: stats.overruns,
    },
    record,
  };
}

/** Encode + decode of the same messages, best of 5 rounds (µs per message). */
function sameData(messages) {
  const out = {};
  for (const [name, codec] of Object.entries(CODECS)) {
    const encoded = messages.map((m) => codec.encodeSnapshot(m));
    const bytes = encoded.map((e) => (typeof e === "string" ? e.length : e.byteLength));
    const time = (fn) => {
      let best = Number.POSITIVE_INFINITY;
      for (let round = 0; round < 5; round++) {
        const t0 = performance.now();
        for (let k = 0; k < 5; k++) for (let i = 0; i < messages.length; i++) fn(i);
        best = Math.min(best, ((performance.now() - t0) * 1000) / (messages.length * 5));
      }
      return best;
    };
    const encodeUs = time((i) => codec.encodeSnapshot(messages[i]));
    const decodeUs = time((i) => codec.decodeSnapshot(encoded[i]));
    out[name] = {
      bytesPerSnapshot: Math.round(bytes.reduce((a, b) => a + b, 0) / bytes.length),
      minBytes: Math.min(...bytes),
      maxBytes: Math.max(...bytes),
      downKBsAt30Hz: +(((bytes.reduce((a, b) => a + b, 0) / bytes.length) * 30) / 1024).toFixed(2),
      encodeUs: +encodeUs.toFixed(2),
      decodeUs: +decodeUs.toFixed(2),
    };
  }
  const entities = messages.reduce((a, m) => a + m.entities.length, 0) / messages.length;
  return { messages: messages.length, avgEntities: +entities.toFixed(1), ...out };
}

const bin = await live("bin");
const json = await live("json");
const sample = bin.record.slice(-300);
const same = sameData(sample);
delete bin.record;
delete json.record;
const result = { node: process.version, live: { bin, json }, sameData: same };
mkdirSync(OUT, { recursive: true });
writeFileSync(new URL("codec.json", OUT), `${JSON.stringify(result, null, 1)}\n`);
writeFileSync(new URL("snapshot-sample.json", OUT), `${JSON.stringify(sample.at(-1), null, 1)}\n`);
console.log(JSON.stringify(result, null, 1));
