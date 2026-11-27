/**
 * Lab 7: does pooling bullets change what reaches the old generation? Eight bots fight in the Classic
 * arena for 120 simulated seconds (7 200 steps of 1/60 s, run as fast as the CPU allows) — once with
 * the bullet pool and once with `Bullet.release` replaced by a no-op (every shot is a `new Bullet`).
 * Each run is a child process under `--trace-gc-nvp`; the parent sums what V8 reports:
 * scavenges and the bytes they promoted, mark-compacts and their pauses.
 *
 *   node shared/tools/lab7-bullet-pool.ts      → docs/lab-07/bullet-pool.json
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { asPlayerId, type PlayerId } from "../src/ids.ts";
import { ARENAS } from "../src/sim/arenas.ts";
import { botControls } from "../src/sim/bot.ts";
import { Bullet, pooledBullets } from "../src/sim/bullet.ts";
import type { Controls } from "../src/sim/controls.ts";
import { createArena } from "../src/sim/game.ts";
import { addPlayer, spawnShipFor } from "../src/sim/players.ts";

const STEPS = 7200;
const RUNS = 3;

function child(mode: "pool" | "new"): void {
  if (mode === "new") Bullet.release = () => {}; // the experiment's switch: nothing goes back
  const world = createArena({ seed: 7, arena: ARENAS.classic });
  const ids: PlayerId[] = [];
  for (let i = 1; i <= 8; i++) {
    const id = asPlayerId(`bot${i}`);
    addPlayer(world, { id, name: `Bot ${i}`, bot: true });
    spawnShipFor(world, id);
    ids.push(id);
  }
  let fired = 0;
  world.on("fired", () => {
    fired += 1;
  });
  const inputs = new Map<PlayerId, Controls>();
  const t0 = performance.now();
  for (let s = 0; s < STEPS; s++) {
    for (const id of ids) inputs.set(id, botControls(world, id));
    world.step(1 / 60, inputs);
  }
  const ms = performance.now() - t0;
  console.log(`RESULT ${JSON.stringify({ fired, pooled: pooledBullets(), ms: Math.round(ms) })}`);
}

interface GcSummary {
  scavenges: number;
  promotedKB: number;
  markCompacts: number;
  markCompactPauseMs: number;
  fired: number;
  stepMsTotal: number;
}

function run(mode: "pool" | "new"): GcSummary {
  const self = fileURLToPath(import.meta.url);
  const r = spawnSync(process.execPath, ["--trace-gc-nvp", self, "--child", mode], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = r.stdout;
  let scavenges = 0;
  let promoted = 0;
  let markCompacts = 0;
  let mcPause = 0;
  for (const line of out.split("\n")) {
    const gc = /\bgc=(\w+)/.exec(line)?.[1];
    if (!gc) continue;
    const pause = Number(/\bpause=([\d.]+)/.exec(line)?.[1] ?? 0);
    if (gc === "s") {
      scavenges += 1;
      promoted += Number(/\bpromoted=(\d+)/.exec(line)?.[1] ?? 0);
    } else if (gc === "ms" || gc === "mmc") {
      markCompacts += 1;
      mcPause += pause;
    }
  }
  const result = /RESULT (.*)/.exec(out)?.[1];
  if (!result) throw new Error(`child failed: ${r.stderr}`);
  const { fired, ms } = JSON.parse(result) as { fired: number; ms: number };
  return {
    scavenges,
    promotedKB: Math.round(promoted / 1024),
    markCompacts,
    markCompactPauseMs: Math.round(mcPause * 10) / 10,
    fired,
    stepMsTotal: ms,
  };
}

if (process.argv[2] === "--child") {
  child(process.argv[3] === "new" ? "new" : "pool");
} else {
  const runs: Record<"pool" | "new", GcSummary[]> = { pool: [], new: [] };
  for (let i = 0; i < RUNS; i++) {
    runs.new.push(run("new"));
    runs.pool.push(run("pool"));
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
  const summary = Object.fromEntries(
    (["new", "pool"] as const).map((mode) => [
      mode,
      Object.fromEntries(
        (Object.keys(runs[mode][0] ?? {}) as (keyof GcSummary)[]).map((k) => [
          k,
          median(runs[mode].map((r) => r[k])),
        ]),
      ),
    ]),
  );
  const doc = {
    date: new Date().toISOString(),
    node: process.version,
    steps: STEPS,
    runs: RUNS,
    note: "median of the runs; 8 bots, Classic arena, seed 7, dt 1/60",
    summary,
    runsRaw: runs,
  };
  const path = fileURLToPath(new URL("../../docs/lab-07/bullet-pool.json", import.meta.url));
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
}
