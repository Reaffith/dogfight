/**
 * Lab 7, M3: a 30-second session under the DevTools protocol, the numbers the lab asks for.
 *
 *   npm run build -w client -- --minify false   (readable function names in the profiles)
 *   xvfb-run -a node client/tools/profile.ts <label> [room|offline] [seconds]
 *
 * Starts the server (serving client/dist) on :8090, opens Chromium (headful: frame timing in a
 * headless browser is not real), and plays:
 *   room     a server room, me + 7 server bots (a room holds 8), heavy shooting
 *   offline  the offline match with ?bots=8 — the whole simulation runs in the page
 * while recording, through CDP: a CPU profile (self time), a sampling heap profile (who allocates),
 * a trace (GC pauses, User Timing spans from ?marks) and the page's own per-frame samples.
 * Writes docs/lab-07/profile-<scenario>-<label>.json (+ .cpuprofile for DevTools).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type CDPSession, chromium, type Page } from "playwright";

const label = process.argv[2] ?? "run";
/**
 * MODE=clean (default): only the trace (GC events, frames) and the page's own frame samples — no
 * CPU or heap profiler, no ?marks: they allocate and even trigger GCs ("sampling profiler" is a GC
 * reason), and this run is the one that counts GC pauses and dropped frames.
 * MODE=profile: CPU profile, sampling heap profile and User Timing spans — who does the work.
 */
const MODE = process.env.MODE === "profile" ? "profile" : "clean";
const PROFILING = MODE === "profile";
const MARKS = (MODE === "profile" ? "&marks" : "") + (process.env.EXTRA ?? "");
const scenario = process.argv[3] === "offline" ? "offline" : "room";
const SECONDS = Number(process.argv[4] ?? 30);
const PORT = 8090;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const OUT = `${ROOT}docs/lab-07/`;
mkdirSync(OUT, { recursive: true });

/** SERVER_PROF=1: the server runs under --cpu-prof (Lab 7: "--cpu-prof a 60-s match"). */
const SERVER_PROF = process.env.SERVER_PROF === "1";
const PROF_DIR = `${OUT}server-${label}`;

function startServer(): Promise<ChildProcess> {
  const args = SERVER_PROF
    ? ["--cpu-prof", `--cpu-prof-dir=${PROF_DIR}`, "server/src/main.ts"]
    : ["server/src/main.ts"];
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", LOG_LEVEL: "warn" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 8000);
    const poll = async () => {
      try {
        const r = await fetch(`${BASE}/health`);
        if (r.ok) {
          clearTimeout(t);
          resolve(child);
          return;
        }
      } catch {
        // not yet
      }
      setTimeout(poll, 100);
    };
    void poll();
  });
}

const pct = (sorted: number[], p: number) =>
  sorted.length ? (sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0) : 0;
const r2 = (v: number) => Math.round(v * 100) / 100;
function summary(values: number[]) {
  const s = [...values].sort((a, b) => a - b);
  return {
    n: s.length,
    p50: r2(pct(s, 0.5)),
    p95: r2(pct(s, 0.95)),
    p99: r2(pct(s, 0.99)),
    max: r2(s.at(-1) ?? 0),
  };
}

interface CpuNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  hitCount?: number;
  children?: number[];
}
interface CpuProfile {
  nodes: CpuNode[];
  startTime: number;
  endTime: number;
  samples: number[];
  timeDeltas: number[];
}
interface HeapNode {
  callFrame: { functionName: string; url: string; lineNumber: number };
  selfSize: number;
  children: HeapNode[];
}

const short = (cf: { functionName: string; url: string; lineNumber: number }) => {
  const file = cf.url.split("/").pop()?.replace(/\?.*$/, "") ?? "";
  return `${cf.functionName || "(anonymous)"}${file ? ` ${file}:${cf.lineNumber + 1}` : ""}`;
};

function selfTimes(profile: CpuProfile) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const total = new Map<string, number>();
  const end = profile.timeDeltas.length;
  for (let i = 0; i < end; i++) {
    const node = byId.get(profile.samples[i] ?? -1);
    if (!node) continue;
    const key = short(node.callFrame);
    total.set(key, (total.get(key) ?? 0) + (profile.timeDeltas[i + 1] ?? 0) / 1000);
  }
  const all = [...total.values()].reduce((a, b) => a + b, 0);
  return {
    totalMs: r2(all),
    top: [...total.entries()]
      .filter(([k]) => !k.startsWith("(idle)") && !k.startsWith("(program)"))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([fn, ms]) => ({ fn, ms: r2(ms), pct: r2((ms / all) * 100) })),
  };
}

function allocators(head: HeapNode) {
  const total = new Map<string, number>();
  const walk = (n: HeapNode) => {
    if (n.selfSize) {
      const key = short(n.callFrame);
      total.set(key, (total.get(key) ?? 0) + n.selfSize);
    }
    for (const c of n.children) walk(c);
  };
  walk(head);
  const all = [...total.values()].reduce((a, b) => a + b, 0);
  return {
    sampledMB: r2(all / 1048576),
    top: [...total.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([fn, bytes]) => ({ fn, kb: Math.round(bytes / 1024), pct: r2((bytes / all) * 100) })),
  };
}

async function autopilot(page: Page, seconds: number) {
  await page.keyboard.down("Space");
  await page.keyboard.down("ArrowUp");
  const end = Date.now() + seconds * 1000;
  let i = 0;
  while (Date.now() < end) {
    const key = i % 2 ? "ArrowLeft" : "ArrowRight";
    await page.keyboard.down(key);
    await page.waitForTimeout(400 + (i % 3) * 150);
    await page.keyboard.up(key);
    if (i % 5 === 4) {
      await page.keyboard.up("ArrowUp");
      await page.waitForTimeout(300);
      await page.keyboard.down("ArrowUp");
    }
    i += 1;
  }
  await page.keyboard.up("Space");
  await page.keyboard.up("ArrowUp");
}

async function record(cdp: CDPSession, page: Page, seconds: number) {
  const events: Array<{
    name: string;
    dur?: number;
    ph: string;
    cat: string;
    tid: number;
    ts: number;
    id?: string;
    id2?: { local?: string };
    args?: Record<string, unknown>;
  }> = [];
  cdp.on("Tracing.dataCollected", (e: { value: typeof events }) => events.push(...e.value));
  const tracingDone = new Promise<void>((r) => cdp.once("Tracing.tracingComplete", () => r()));
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("HeapProfiler.enable");
  await cdp.send("Tracing.start", {
    categories: "devtools.timeline,v8,disabled-by-default-v8.gc,blink.user_timing",
    options: "record-continuously",
  });
  await page.evaluate(() => {
    const p = (window as unknown as { __dogfight: { probe: { frames: unknown[] } } }).__dogfight
      .probe;
    p.frames.length = 0;
  });
  await cdp.send("Profiler.start");
  // every sampled allocation, not just the ones still alive at the end (the garbage is the point)
  await cdp.send("HeapProfiler.startSampling", {
    samplingInterval: 16384,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  const heap: number[] = [];
  const sampler = setInterval(() => {
    void cdp
      .send("Runtime.getHeapUsage")
      .then((h: { usedSize: number }) => heap.push(Math.round(h.usedSize / 1024)));
  }, 250);
  await autopilot(page, seconds);
  clearInterval(sampler);
  const empty: CpuProfile = { nodes: [], startTime: 0, endTime: 0, samples: [], timeDeltas: [] };
  const { profile } = PROFILING
    ? ((await cdp.send("Profiler.stop")) as { profile: CpuProfile })
    : { profile: empty };
  const { profile: heapProfile } = PROFILING
    ? ((await cdp.send("HeapProfiler.stopSampling")) as { profile: { head: HeapNode } })
    : {
        profile: {
          head: {
            callFrame: { functionName: "", url: "", lineNumber: 0 },
            selfSize: 0,
            children: [],
          },
        },
      };
  await cdp.send("Tracing.end");
  await tracingDone;
  const frames = (await page.evaluate(
    () =>
      (window as unknown as { __dogfight: { probe: { frames: number[][] } } }).__dogfight.probe
        .frames,
  )) as Array<[number, number, number, number]>;
  return { profile, heapProfile, events, frames, heap };
}

const server = await startServer();
const browser = await chromium.launch({
  headless: process.env.HEADLESS === "1",
  args: ["--window-size=1280,800"],
});
try {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 720 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  if (scenario === "offline") {
    await page.goto(`${BASE}/?autostart&bots=8&probe${MARKS}`);
    await page.waitForFunction(() => {
      const d = (window as unknown as { __dogfight?: { world?: { size: number } } }).__dogfight;
      return (d?.world?.size ?? 0) > 5;
    });
  } else {
    await page.goto(`${BASE}/?probe${MARKS}`);
    await page.waitForSelector('.lobby li[data-id="open-space-3"]');
    await page.click('.lobby li[data-id="open-space-3"]');
    await page.click(".lobby .join");
    await page.waitForFunction(
      () =>
        (window as unknown as { __dogfight: { probe: { connection?: { status: string } } } })
          .__dogfight.probe.connection?.status === "open",
    );
    const r = await fetch(`${BASE}/api/rooms/open-space-3/bots`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ count: 7 }),
    });
    if (!r.ok) throw new Error(`bots: HTTP ${r.status}`);
  }
  await page.waitForTimeout(3000); // warm-up: JIT, assets, the first explosions
  const cdp = await ctx.newCDPSession(page);
  const rec = await record(cdp, page, SECONDS);

  const mainTid = (() => {
    const counts = new Map<number, number>();
    for (const e of rec.events)
      if (e.name === "FunctionCall" || e.name === "FireAnimationFrame")
        counts.set(e.tid, (counts.get(e.tid) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  })();
  const gc = (name: string) => {
    const list = rec.events.filter((e) => e.name === name && e.ph === "X" && e.tid === mainTid);
    const durs = list.map((e) => (e.dur ?? 0) / 1000);
    const types = new Map<string, number>();
    for (const e of list) {
      const t = String(
        (e.args?.data as { type?: string } | undefined)?.type ?? e.args?.type ?? "?",
      );
      types.set(t, (types.get(t) ?? 0) + 1);
    }
    return {
      count: durs.length,
      totalMs: r2(durs.reduce((a, b) => a + b, 0)),
      maxMs: r2(Math.max(0, ...durs)),
      types: Object.fromEntries(types),
      heapAfterKB: list.map((e) =>
        Math.round(Number((e.args?.usedHeapSizeAfter as number | undefined) ?? 0) / 1024),
      ),
    };
  };
  /** performance.measure() shows up in the trace as async begin/end pairs. */
  const timing = (name: string) => {
    const open = new Map<string, number>();
    const durs: number[] = [];
    for (const e of rec.events) {
      if (!e.cat.includes("blink.user_timing") || e.name !== name) continue;
      const key = e.id ?? e.id2?.local ?? "";
      if (e.ph === "b") open.set(key, e.ts);
      else if (e.ph === "e") {
        const start = open.get(key);
        if (start !== undefined) durs.push((e.ts - start) / 1000);
        open.delete(key);
      } else if (e.ph === "X") durs.push((e.dur ?? 0) / 1000);
    }
    return summary(durs);
  };
  /** What ran on the main thread during each frame that missed a vsync (a gap > 25 ms between rAFs). */
  const longFrames = (() => {
    const main = rec.events.filter((e) => e.tid === mainTid && e.ph === "X");
    const rafs = main.filter((e) => e.name === "FireAnimationFrame").map((e) => e.ts);
    const gaps: Array<[number, number]> = [];
    for (let i = 1; i < rafs.length; i++) {
      const a = rafs[i - 1] ?? 0;
      const b = rafs[i] ?? 0;
      if (b - a > 25_000) gaps.push([a, b]);
    }
    const names = new Map<string, number>();
    let withMajor = 0;
    let withMinor = 0;
    for (const [a, b] of gaps) {
      const inside = main.filter((e) => e.ts >= a && e.ts < b && (e.dur ?? 0) > 2000);
      if (inside.some((e) => e.name === "MajorGC")) withMajor += 1;
      if (inside.some((e) => e.name === "MinorGC")) withMinor += 1;
      for (const n of new Set(inside.map((e) => e.name))) names.set(n, (names.get(n) ?? 0) + 1);
    }
    return {
      count: gaps.length,
      withMajorGC: withMajor,
      withMinorGC: withMinor,
      busiestEvents: [...names.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8),
    };
  })();
  const deltas = rec.frames.map((f) => f[1]);
  const work = rec.frames.map((f) => f[3]);
  const stats = await (await fetch(`${BASE}/api/stats`)).json();
  const health = await (await fetch(`${BASE}/health`)).json();
  const result = {
    label,
    scenario,
    mode: MODE,
    seconds: SECONDS,
    date: new Date().toISOString(),
    userAgent: await page.evaluate(() => navigator.userAgent),
    frames: {
      interval: summary(deltas),
      work: summary(work),
      over25ms: deltas.filter((d) => d > 25).length,
      over16_7msWork: work.filter((w) => w > 16.7).length,
    },
    gc: { minor: gc("MinorGC"), major: gc("MajorGC") },
    longFrames,
    heapKB: { min: Math.min(...rec.heap), max: Math.max(...rec.heap), series: rec.heap },
    spans: {
      simulate: timing("simulate"),
      render: timing("render"),
      decode: timing("decode"),
      decodePost: timing("decode-post"),
      decodeReceive: timing("decode-receive"),
      reconcile: timing("reconcile"),
    },
    cpu: selfTimes(rec.profile),
    allocations: allocators(rec.heapProfile.head),
    entities: await page.evaluate(
      () =>
        (window as unknown as { __dogfight: { world?: { size: number } } }).__dogfight.world
          ?.size ?? 0,
    ),
    serverMatches: stats.matches?.map(
      (m: { room: string; players: number; bots: number; tickMs: unknown }) => ({
        room: m.room,
        players: m.players,
        bots: m.bots,
        tickMs: m.tickMs,
      }),
    ),
    serverHealth: health,
    errors,
  };
  const base = `${OUT}${MODE}-${scenario}-${label}`;
  writeFileSync(`${base}.json`, `${JSON.stringify(result, null, 2)}\n`);
  if (MODE === "profile") writeFileSync(`${base}.cpuprofile`, JSON.stringify(rec.profile));
  console.log(
    JSON.stringify(
      {
        frames: result.frames,
        gc: result.gc,
        heapKB: { min: result.heapKB.min, max: result.heapKB.max },
        cpu: result.cpu.top.slice(0, 5),
        alloc: result.allocations.top.slice(0, 5),
        spans: result.spans,
        entities: result.entities,
        errors,
      },
      null,
      1,
    ),
  );
} finally {
  await browser.close();
  server.kill("SIGTERM");
  await new Promise((r) => server.once("exit", r)); // --cpu-prof writes its file on exit
}
