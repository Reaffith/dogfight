/**
 * Lab 7, M4: how many players one server process holds.
 *
 *   node server/tools/loadtest.ts [8,32,64,128,192,256] [seconds per step]
 *
 * Starts the server on :8091 (MAX_ROOMS=130), then for each N: opens N headless WebSocket clients
 * (8 per room — a room holds 8), each sending one binary input per tick along a scripted path
 * (turning, thrusting, shooting) and counting the snapshot bytes it gets back without decoding them
 * (the load generator must stay cheap: it shares the machine). After a warm-up it samples /health
 * and /api/stats every second: per-match tick time, timer lateness, event-loop utilization, RSS,
 * bytes/s. Writes docs/lab-07/loadtest-$LABEL.json. SERVER_PROF=1 runs the server under --cpu-prof
 * (the profile goes to docs/lab-07/loadtest-$LABEL/).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CODECS } from "@dogfight/shared/codec/index.ts";
import { asSeq } from "@dogfight/shared/ids.ts";
import { WebSocket } from "ws";

const STEPS = (process.argv[2] ?? "8,32,64,128,192,256").split(",").map(Number);
const SECONDS = Number(process.argv[3] ?? 12);
const PORT = 8091;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const OUT = `${ROOT}docs/lab-07/`;
const LABEL = process.env.LABEL ?? "run";
mkdirSync(OUT, { recursive: true });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function startServer(): Promise<ChildProcess> {
  const prof =
    process.env.SERVER_PROF === "1" ? ["--cpu-prof", `--cpu-prof-dir=${OUT}loadtest-${LABEL}`] : [];
  const child = spawn(process.execPath, [...prof, "server/src/main.ts"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: "127.0.0.1",
      LOG_LEVEL: "warn",
      LOG_DIR: "/tmp/dogfight-loadtest-logs",
      MAX_ROOMS: "130",
      // every load client comes from 127.0.0.1: the Lab 8 per-IP limits would refuse them
      MAX_CONNECTIONS_PER_IP: "100000",
      HANDSHAKES_PER_IP_PER_S: "100000",
      HANDSHAKE_BURST: "100000",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return child;
    } catch {
      // not yet
    }
    await sleep(100);
  }
  throw new Error("server did not start");
}

interface Client {
  socket: WebSocket;
  bytes: number;
  timer: ReturnType<typeof setInterval> | undefined;
}

async function connect(room: string, n: number): Promise<Client> {
  const socket = new WebSocket(`${BASE.replace("http", "ws")}/ws`);
  const client: Client = { socket, bytes: 0, timer: undefined };
  socket.on("message", (data: Buffer) => {
    client.bytes += data.length;
  });
  socket.on("error", () => {});
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  socket.send(JSON.stringify({ v: 1, type: "join", room, name: `load${n}` }));
  let seq = 0;
  client.timer = setInterval(() => {
    seq += 1;
    const t = seq + n * 17;
    const input = {
      turn: (t >> 5) % 3 === 0 ? -1 : (t >> 5) % 3 === 1 ? 0 : 1,
      thrust: t % 90 < 60,
      brake: false,
      fire: t % 6 === 0,
    } as const;
    if (socket.readyState === WebSocket.OPEN)
      socket.send(CODECS.bin.encodeInput({ seq: asSeq(seq), inputs: [input] }));
  }, 1000 / 30);
  return client;
}

async function ensureRooms(count: number): Promise<string[]> {
  const list = (await (await fetch(`${BASE}/api/rooms`)).json()) as {
    rooms: Array<{ id: string; maxPlayers: number }>;
  };
  const rooms = list.rooms.filter((r) => r.maxPlayers === 8).map((r) => r.id);
  while (rooms.length < count) {
    const r = await fetch(`${BASE}/api/rooms`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: `load ${rooms.length}`, arena: "classic", maxPlayers: 8 }),
    });
    const body = (await r.json()) as { room: { id: string } };
    rooms.push(body.room.id);
  }
  return rooms;
}

const server = await startServer();
const results: unknown[] = [];
const clients: Client[] = [];
try {
  for (const n of STEPS) {
    const rooms = await ensureRooms(Math.ceil(n / 8));
    while (clients.length < n) {
      const i = clients.length;
      clients.push(await connect(rooms[Math.floor(i / 8)] ?? "classic-1-1", i));
    }
    await sleep(3000); // warm-up: matches start, the JIT settles
    await fetch(`${BASE}/health?reset`);
    const bytes0 = clients.reduce((a, c) => a + c.bytes, 0);
    const samples: Array<{
      elu: number;
      rss: number;
      tickP99: number;
      tickP50: number;
      jitterP99: number;
      overruns: number;
    }> = [];
    for (let s = 0; s < SECONDS; s++) {
      await sleep(1000);
      const health = (await (await fetch(`${BASE}/health`)).json()) as {
        eventLoopUtilization: number;
        memory: { rss: number };
      };
      const stats = (await (await fetch(`${BASE}/api/stats`)).json()) as {
        matches: Array<{
          tickMs: { p50: number; p99: number };
          jitterMs: { p99: number };
          overruns: number;
        }>;
      };
      const ms = stats.matches;
      samples.push({
        elu: health.eventLoopUtilization,
        rss: Math.round(health.memory.rss / 1048576),
        tickP99: Math.max(0, ...ms.map((m) => m.tickMs.p99)),
        tickP50: ms.length ? ms.reduce((a, m) => a + m.tickMs.p50, 0) / ms.length : 0,
        jitterP99: Math.max(0, ...ms.map((m) => m.jitterMs.p99)),
        overruns: ms.reduce((a, m) => a + m.overruns, 0),
      });
    }
    const bytes = clients.reduce((a, c) => a + c.bytes, 0) - bytes0;
    const last = samples.slice(-Math.max(1, SECONDS - 2));
    const avg = (k: keyof (typeof samples)[number]) =>
      last.reduce((a, x) => a + x[k], 0) / last.length;
    const row = {
      players: n,
      rooms: Math.ceil(n / 8),
      tickP50Ms: Math.round(avg("tickP50") * 100) / 100,
      tickP99Ms: Math.round(Math.max(...last.map((x) => x.tickP99)) * 100) / 100,
      timerLateP99Ms: Math.round(Math.max(...last.map((x) => x.jitterP99)) * 100) / 100,
      eventLoopUtilization: Math.round(avg("elu") * 1000) / 1000,
      budgetUsedMsPerTick: Math.round(avg("elu") * (1000 / 30) * 10) / 10,
      rssMB: Math.round(avg("rss")),
      overruns: last.at(-1)?.overruns ?? 0,
      kbPerSecDown: Math.round(bytes / SECONDS / 1024),
    };
    results.push(row);
    console.log(JSON.stringify(row));
  }
} finally {
  for (const c of clients) {
    clearInterval(c.timer);
    c.socket.close();
  }
  server.kill("SIGTERM");
  await new Promise((r) => server.once("exit", r));
}
writeFileSync(
  `${OUT}loadtest-${LABEL}.json`,
  `${JSON.stringify({ date: new Date().toISOString(), node: process.version, cpus: (await import("node:os")).cpus().length, steps: results }, null, 2)}\n`,
);
