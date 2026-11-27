/**
 * Lab 5 measurements in real browsers, against a running server (npm run build && npm start):
 *
 *   node client/tools/net-demo.js [base=http://localhost:8080] [what=all|latency|corrections|delay|gif]
 *
 *  latency      key press → first rendered change of the own ship, prediction off vs on, at 100 ms
 *  corrections  15 s of flying: correction per snapshot with the shared integrate, with Math.random()
 *               in it (?nondet), and with reconciliation off; netgraph screenshots
 *  delay        interpolation delay 0…5 ticks at 100 ± 30 ms, 2 % loss: share of frames where the
 *               render time ran past the newest snapshot (the picture stalls)
 *  gif          two windows dogfighting for 20 s at 100 ± 30 ms, 2 % loss → docs/lab-05/dogfight.gif
 *
 * Needs: npm i --no-save playwright && npx playwright install chromium; ffmpeg for the GIF.
 * The pilot is a few lines injected into each page that press the same keys a person would
 * (synthetic KeyboardEvents on window), aiming at the nearest enemy.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const BASE = process.argv[2] ?? "http://localhost:8080";
const WHAT = process.argv[3] ?? "all";
const OUT = fileURLToPath(new URL("../../docs/lab-05/", import.meta.url));
mkdirSync(OUT, { recursive: true });
const results = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openPlayer(context, { name, room = "classic-1-1", query = "" }) {
  const page = await context.newPage();
  page.on("pageerror", (e) => console.error(`[${name}]`, e.message));
  await page.goto(`${BASE}/?probe&${query}`);
  await page.waitForSelector(`.lobby li[data-id="${room}"]`);
  await page.fill(".lobby .name input", name);
  await page.click(`.lobby li[data-id="${room}"]`);
  await page.click(".lobby .join");
  await page.waitForFunction(() => window.__dogfight.net?.buffer.latest != null);
  return page;
}

/** In-page autopilot: turn towards the nearest enemy (else the nearest asteroid), thrust, shoot. */
async function startPilot(page, { seed = 1 } = {}) {
  await page.evaluate((seed) => {
    const keys = new Set();
    const set = (code, down) => {
      if (down === keys.has(code)) return;
      if (down) keys.add(code);
      else keys.delete(code);
      window.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", { code }));
    };
    let wobble = seed;
    window.__pilot = setInterval(() => {
      const net = window.__dogfight.net;
      const me = net && [...net].find((e) => e.kind === "ship" && e.playerId === "p1");
      if (!me) {
        for (const k of ["ArrowLeft", "ArrowRight", "ArrowUp", "Space"]) set(k, false);
        return;
      }
      const torus = (a, b, size) => {
        let d = b - a;
        if (d > size / 2) d -= size;
        if (d < -size / 2) d += size;
        return d;
      };
      let best = null;
      for (const e of net) {
        if (e === me || (e.kind !== "ship" && e.kind !== "asteroid")) continue;
        const dx = torus(me.pos.x, e.pos.x, net.width);
        const dy = torus(me.pos.y, e.pos.y, net.height);
        const d = Math.hypot(dx, dy) * (e.kind === "ship" ? 0.4 : 1);
        if (!best || d < best.d) best = { d, dx, dy, dist: Math.hypot(dx, dy) };
      }
      if (!best) return;
      wobble = (wobble * 1103515245 + 12345) % 2147483648;
      const aim = Math.atan2(best.dy, best.dx) + (wobble / 2147483648 - 0.5) * 0.3;
      const diff = Math.atan2(Math.sin(aim - me.angle), Math.cos(aim - me.angle));
      set("ArrowLeft", diff < -0.08);
      set("ArrowRight", diff > 0.08);
      set("ArrowUp", Math.abs(diff) < 0.7 && best.dist > 260);
      set("ArrowDown", best.dist < 140);
      set("Space", Math.abs(diff) < 0.2 && best.dist < 650);
    }, 33);
  }, seed);
}

async function latency(browser) {
  const out = {};
  for (const predict of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await openPlayer(context, {
      name: predict ? "Pred" : "Dumb",
      room: "open-space-3",
      query: `lag=100&predict=${predict ? 1 : 0}`,
    });
    await sleep(1500);
    const samples = [];
    for (let i = 0; i < 10; i++) {
      const ms = await page.evaluate(
        () =>
          new Promise((resolve) => {
            const net = window.__dogfight.net;
            const angle = () =>
              [...net].find((e) => e.kind === "ship" && e.playerId === "p1")?.angle;
            const before = angle();
            const t0 = performance.now();
            window.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowLeft" }));
            const poll = () => {
              const a = angle();
              if (a !== undefined && before !== undefined && Math.abs(a - before) > 1e-6) {
                window.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowLeft" }));
                resolve(performance.now() - t0);
              } else requestAnimationFrame(poll);
            };
            requestAnimationFrame(poll);
          }),
      );
      samples.push(ms);
      await sleep(400);
    }
    samples.sort((a, b) => a - b);
    out[predict ? "prediction" : "noPrediction"] = {
      rttMs: Math.round(await page.evaluate(() => window.__dogfight.net.net.rtt)),
      medianMs: Math.round(samples[5]),
      minMs: Math.round(samples[0]),
      maxMs: Math.round(samples.at(-1)),
    };
    await page.keyboard.down("ArrowUp");
    await sleep(1200);
    await page.screenshot({
      path: join(OUT, predict ? "netgraph-prediction.png" : "netgraph-no-prediction.png"),
    });
    await context.close();
  }
  results.latency = out;
}

async function corrections(browser) {
  const out = {};
  const runs = [
    ["deterministic", "lag=100&jitter=30&drop=2"],
    ["mathRandom", "lag=100&jitter=30&drop=2&nondet"],
    ["noReconciliation", "lag=100&jitter=30&drop=2&reconcile=0"],
  ];
  for (const [label, query] of runs) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await openPlayer(context, {
      name: label.slice(0, 12),
      room: "open-space-3",
      query,
    });
    await startPilot(page, { seed: 7 });
    const series = [];
    const t0 = Date.now();
    await page.evaluate(() => {
      window.__corrections = [];
      const net = window.__dogfight.net;
      let last = net.net.snapshots;
      window.__collector = setInterval(() => {
        if (net.net.snapshots !== last) {
          last = net.net.snapshots;
          window.__corrections.push([performance.now(), net.net.correction]);
        }
      }, 5);
    });
    await sleep(15_000);
    series.push(...(await page.evaluate(() => window.__corrections)));
    await page.screenshot({ path: join(OUT, `netgraph-${label}.png`) });
    const values = series.map(([, c]) => c).sort((a, b) => a - b);
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    out[label] = {
      snapshots: values.length,
      meanPx: +mean.toFixed(4),
      p50Px: +values[Math.floor(values.length / 2)].toFixed(4),
      p99Px: +values[Math.floor(values.length * 0.99)].toFixed(4),
      maxPx: +values.at(-1).toFixed(4),
      seconds: (Date.now() - t0) / 1000,
      series: series.map(([t, c]) => [+((t - series[0][0]) / 1000).toFixed(3), +c.toPrecision(3)]),
    };
    await context.close();
  }
  results.corrections = out;
}

async function delay(browser) {
  const out = [];
  const context = await browser.newContext({ viewport: { width: 960, height: 540 } });
  const page = await openPlayer(context, {
    name: "Delay",
    room: "asteroid-belt-2",
    query: "lag=100&jitter=30&drop=2",
  });
  await sleep(2000);
  for (const ticks of [0, 1, 2, 3, 4, 5]) {
    const r = await page.evaluate(async (ticks) => {
      const net = window.__dogfight.net;
      net.settings.interpDelayTicks = ticks;
      await new Promise((r) => setTimeout(r, 500));
      const s0 = net.net.starvedFrames;
      let frames = 0;
      await new Promise((resolve) => {
        const end = performance.now() + 8000;
        const f = () => {
          frames += 1;
          if (performance.now() < end) requestAnimationFrame(f);
          else resolve();
        };
        requestAnimationFrame(f);
      });
      return { starved: net.net.starvedFrames - s0, frames, renderDelayMs: net.net.renderDelayMs };
    }, ticks);
    out.push({
      ticks,
      delayMs: Math.round((ticks * 1000) / 30),
      starvedPct: +((100 * r.starved) / r.frames).toFixed(2),
      frames: r.frames,
    });
  }
  await context.close();
  results.delay = out;
}

async function gif(browser) {
  const dir = mkdtempSync(join(tmpdir(), "dogfight-gif-"));
  const size = { width: 960, height: 540 };
  const ca = await browser.newContext({
    viewport: size,
    recordVideo: { dir: join(dir, "a"), size },
  });
  const cb = await browser.newContext({
    viewport: size,
    recordVideo: { dir: join(dir, "b"), size },
  });
  const q = "lag=100&jitter=30&drop=2";
  const a = await openPlayer(ca, { name: "Taras", room: "duel-4", query: q });
  const b = await openPlayer(cb, { name: "Olena", room: "duel-4", query: q });
  await startPilot(a, { seed: 3 });
  await startPilot(b, { seed: 11 });
  await sleep(23_000);
  const scores = await Promise.all(
    [a, b].map((p) =>
      p.evaluate(() =>
        [...window.__dogfight.net.players.values()].map((x) => `${x.name} ${x.score}`),
      ),
    ),
  );
  await a.screenshot({ path: join(OUT, "window-a.png") });
  await b.screenshot({ path: join(OUT, "window-b.png") });
  await ca.close();
  await cb.close();
  const va = join(dir, "a", readdirSync(join(dir, "a"))[0]);
  const vb = join(dir, "b", readdirSync(join(dir, "b"))[0]);
  const palette = join(dir, "palette.png");
  // both videos from second 2.5 (joined, flying) for 20 s, side by side, 1000 px wide, 10 fps,
  // 64 colours, only changed rectangles re-encoded: ~5 MB
  const filter =
    "[0:v]trim=start=2.5:duration=20,setpts=PTS-STARTPTS[a];[1:v]trim=start=2.5:duration=20,setpts=PTS-STARTPTS[b];[a][b]hstack=inputs=2,fps=10,scale=1000:-1:flags=lanczos";
  const ff = (...args) =>
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", va, "-i", vb, ...args]);
  ff("-filter_complex", `${filter},palettegen=max_colors=64:stats_mode=diff`, palette);
  ff(
    "-i",
    palette,
    "-filter_complex",
    `${filter}[v];[v][2:v]paletteuse=dither=none:diff_mode=rectangle`,
    join(OUT, "dogfight.gif"),
  );
  results.gif = { scores, file: "docs/lab-05/dogfight.gif" };
}

const browser = await chromium.launch();
for (const [name, fn] of Object.entries({ latency, corrections, delay, gif })) {
  if (WHAT !== "all" && WHAT !== name) continue;
  console.log(`— ${name}`);
  await fn(browser);
}
await browser.close();
const file = join(OUT, `browser-${WHAT}.json`);
writeFileSync(file, `${JSON.stringify(results, null, 1)}\n`);
console.log(JSON.stringify(results, (k, v) => (k === "series" ? `[${v.length} points]` : v), 1));
