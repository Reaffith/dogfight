/**
 * Lab 8, M2: chaos against a running server, with the metrics as the judge.
 *
 *   node server/tools/chaos.ts            → docs/lab-08/chaos.json
 *
 * Starts the server on :8093 with three rooms in play (one real WebSocket client sending inputs
 * + 7 server bots in each). Then, while sampling /api/stats and /metrics:
 *   1. calm         10 s: the baseline — tick p99 of every match, event-loop utilization;
 *   2. vanish       one client in room A disappears mid-match (no close frame): its room must go on;
 *   3. garbage      10 s: an attacker in room A sends ~1 000 broken frames a second, reconnecting
 *                   every time it is thrown out — JSON garbage and binary garbage alternately;
 *   4. after        10 s: calm again.
 * The claim to check: the attacker is cut off, refused and counted, and the tick time of the OTHER
 * rooms does not change.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CODECS } from "@dogfight/shared/codec/index.ts";
import { asSeq } from "@dogfight/shared/ids.ts";
import { WebSocket } from "ws";
import { z } from "zod";

const PORT = 8093;
const BASE = `http://127.0.0.1:${PORT}`;
const WS = `ws://127.0.0.1:${PORT}/ws`;
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const OUT = `${ROOT}docs/lab-08/`;
const PHASE_S = Number(process.env.PHASE_S ?? 10);
const ROOMS = ["classic-1-1", "open-space-3", "duel-4"] as const;
mkdirSync(OUT, { recursive: true });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function startServer(): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["server/src/main.ts"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: "127.0.0.1",
      LOG_LEVEL: "error",
      LOG_DIR: "/tmp/dogfight-chaos-logs",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${BASE}/ready`)).ok) return child;
    } catch {
      // not yet
    }
    await sleep(100);
  }
  throw new Error("server did not start");
}

/** A player: joins, then sends one binary INPUT per tick (turning, thrusting, firing). */
function player(room: string, name: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(WS);
    let seq = 0;
    let timer: ReturnType<typeof setInterval> | undefined;
    socket.on("open", () => socket.send(JSON.stringify({ v: 1, type: "join", room, name })));
    socket.on("message", (data, isBinary) => {
      if (isBinary || timer) return;
      const msg = JSON.parse(String(data));
      if (msg.type !== "match") return;
      timer = setInterval(() => {
        seq += 1;
        const input = {
          turn: seq % 90 < 45 ? 1 : -1,
          thrust: true,
          brake: false,
          fire: seq % 3 === 0,
        } as const;
        if (socket.readyState === WebSocket.OPEN)
          socket.send(CODECS.bin.encodeInput({ seq: asSeq(seq), inputs: [input] }));
      }, 1000 / 30);
      resolve(socket);
    });
    socket.on("close", (code) => {
      clearInterval(timer);
      if (!timer) reject(new Error(`${name}: closed with ${code} before the match`));
    });
    socket.on("error", reject);
  });
}

const Stats = z.object({
  matches: z.array(
    z.object({
      room: z.string(),
      tickMs: z.object({ p99: z.number() }),
      ticks: z.number(),
      players: z.number(),
      bots: z.number(),
    }),
  ),
});

interface Sample {
  t: number;
  phase: string;
  ticks: Record<string, { p99: number; ticks: number; players: number; bots: number }>;
  elu: number;
  rejected: Record<string, number>;
  connections: number;
}

function metric(text: string, name: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of text.split("\n")) {
    if (!line.startsWith(name)) continue;
    const m = line.match(/^[a-z_]+(?:\{reason="([a-z_]+)"\})? ([\d.e+-]+)$/);
    if (m) out[m[1] ?? "value"] = Number(m[2]);
  }
  return out;
}

let phase = "calm";
const samples: Sample[] = [];
const t0 = performance.now();
async function sample(): Promise<void> {
  const [stats, metrics] = await Promise.all([
    fetch(`${BASE}/api/stats`).then(async (r) => Stats.parse(await r.json())),
    fetch(`${BASE}/metrics`).then((r) => r.text()),
  ]);
  const ticks: Sample["ticks"] = {};
  for (const m of stats.matches)
    ticks[m.room] = { p99: m.tickMs.p99, ticks: m.ticks, players: m.players, bots: m.bots };
  samples.push({
    t: Math.round((performance.now() - t0) / 100) / 10,
    phase,
    ticks,
    elu: metric(metrics, "dogfight_event_loop_utilization").value ?? 0,
    rejected: metric(metrics, "dogfight_rejected_total"),
    connections: metric(metrics, "dogfight_connections").value ?? 0,
  });
}

/** The attacker: ~`rate` broken frames per second; thrown out, it reconnects at once. */
function attack(rate: number, until: number) {
  const counts = {
    framesSent: 0,
    connected: 0,
    closedByServer: {} as Record<string, number>,
    refused: {} as Record<string, number>,
  };
  const junk = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0x13, 0x37]);
  const loop = (): void => {
    if (performance.now() > until) return;
    const socket = new WebSocket(WS);
    let timer: ReturnType<typeof setInterval> | undefined;
    socket.on("unexpected-response", (_req, res) => {
      counts.refused[res.statusCode ?? 0] = (counts.refused[res.statusCode ?? 0] ?? 0) + 1;
      setTimeout(loop, 5);
    });
    socket.on("error", () => {});
    socket.on("open", () => {
      counts.connected += 1;
      socket.send(JSON.stringify({ v: 1, type: "join", room: ROOMS[0], name: "mallory" }));
      let n = 0;
      timer = setInterval(() => {
        for (let i = 0; i < rate / 100; i++) {
          if (socket.readyState !== WebSocket.OPEN) return;
          n += 1;
          counts.framesSent += 1;
          socket.send(n % 2 ? "{not json at all" : junk); // alternately JSON and binary garbage
        }
      }, 10);
    });
    socket.on("close", (code) => {
      clearInterval(timer);
      if (code) counts.closedByServer[code] = (counts.closedByServer[code] ?? 0) + 1;
      setTimeout(loop, 5);
    });
  };
  loop();
  return counts;
}

const server = await startServer();
try {
  const sockets: WebSocket[] = [];
  // room A has a second person — the one who will vanish — and one bot fewer (8 seats a room)
  const victim = await player(ROOMS[0], "victim");
  for (const room of ROOMS) {
    sockets.push(await player(room, `p-${room}`));
    const res = await fetch(`${BASE}/api/rooms/${room}/bots`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ count: room === ROOMS[0] ? 6 : 7 }),
    });
    if (!res.ok) throw new Error(`bots: ${res.status}`);
  }
  // warm-up: longer than the 10 s of tick samples a match keeps, so "calm" doesn't include the
  // first ticks (cold JIT)
  await sleep(11_000);
  await sample(); // resets the ELU window

  const run = async (name: string, seconds: number) => {
    phase = name;
    for (let s = 0; s < seconds; s++) {
      await sleep(1000);
      await sample();
    }
  };
  await run("calm", PHASE_S);
  phase = "vanish";
  victim.terminate(); // no close frame: the cable was pulled
  await run("vanish", 3);
  const attacker = attack(1000, performance.now() + PHASE_S * 1000);
  await run("garbage", PHASE_S);
  await sleep(200);
  await run("after", PHASE_S);
  for (const s of sockets) s.close();

  // per phase: the worst tick p99 seen in each room, the mean ELU
  const phases = ["calm", "vanish", "garbage", "after"];
  const summary = Object.fromEntries(
    phases.map((p) => {
      const ss = samples.filter((s) => s.phase === p);
      const rooms = Object.fromEntries(
        ROOMS.map((r) => [r, Math.max(...ss.map((s) => s.ticks[r]?.p99 ?? 0))]),
      );
      const elu = ss.reduce((a, s) => a + s.elu, 0) / Math.max(1, ss.length);
      return [p, { tickP99Ms: rooms, elu: Math.round(elu * 1000) / 1000 }];
    }),
  );
  const last = samples.at(-1);
  const result = {
    date: new Date().toISOString(),
    node: process.version,
    phaseSeconds: PHASE_S,
    rooms: ROOMS,
    attacker,
    rejectedAtEnd: last?.rejected,
    victimRoomAfterVanish: samples
      .filter((s) => s.phase === "vanish")
      .map((s) => s.ticks[ROOMS[0]]),
    summary,
    samples,
  };
  writeFileSync(`${OUT}chaos.json`, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ attacker, rejected: last?.rejected, summary }, null, 2));
} finally {
  server.kill("SIGTERM");
  await new Promise((r) => server.once("exit", r));
}
