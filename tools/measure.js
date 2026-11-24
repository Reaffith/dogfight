/**
 * Lab 1, M4: runs the three "break it on purpose" experiments in a real Chromium and writes the
 * numbers to docs/lab-01/results.json.
 *
 *   npm run build && npx vite preview --port 4173 --strictPort   (in another terminal)
 *   npm i --no-save playwright && npx playwright install chromium
 *   node tools/measure.js [http://localhost:4173]
 *
 * The browser is headful on purpose: background-tab throttling only exists for a real window with
 * tabs (on a Linux server run it under xvfb-run). Playwright keeps every page it controls "visible",
 * so the background-tab part starts Chromium directly and talks to it over the DevTools protocol.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const BASE = process.argv[2] ?? "http://localhost:4173";
const OUT = new URL("../docs/lab-01/", import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A passive rAF observer injected before the game: records every vsync-aligned frame of the page,
// so the setInterval scheduler can be compared with the display's own frames.
const INIT = `
  window.__vsync = [];
  window.__vis = [];
  (function tick(t) { if (window.__vsync.length < 50000) window.__vsync.push(t); requestAnimationFrame(tick); })();
  document.addEventListener("visibilitychange", () => window.__vis.push([performance.now(), document.visibilityState]));
`;

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function frameStats(frames, t0, t1) {
  const fr = frames.filter(([now]) => now >= t0 && now < t1);
  const d = fr.map((f) => f[1]);
  const sorted = [...d].sort((a, b) => a - b);
  const mean = d.reduce((a, b) => a + b, 0) / (d.length || 1);
  const std = Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0) / (d.length || 1));
  const seconds = (t1 - t0) / 1000;
  const steps = fr.reduce((a, f) => a + f[2], 0);
  return {
    seconds,
    frames: fr.length,
    framesPerSecond: fr.length / seconds,
    stepsPerSecond: steps / seconds,
    frameMsMean: mean,
    frameMsStd: std,
    frameMsMin: sorted[0] ?? 0,
    frameMsP50: quantile(sorted, 0.5),
    frameMsP99: quantile(sorted, 0.99),
    frameMsMax: sorted.at(-1) ?? 0,
    longFrames: d.filter((x) => x > 25).length,
    maxStepsPerFrame: Math.max(0, ...fr.map((f) => f[2])),
    workMsMax: Math.max(0, ...fr.map((f) => f[3])),
  };
}

async function openGame(browser, query, { throttle = 1 } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.addInitScript(INIT);
  await page.goto(`${BASE}/?probe&sandbox${query ? `&${query}` : ""}`);
  await page.waitForFunction(() => window.__dogfight?.loop.stats.totalFrames > 30);
  const cdp = await context.newCDPSession(page);
  if (throttle !== 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
  return { context, page, cdp };
}

const pageNow = (page) => page.evaluate(() => performance.now());
const dump = (page) =>
  page.evaluate(() => ({
    frames: window.__dogfight.probe.frames,
    timerLate: window.__dogfight.probe.timer.late,
    vsync: window.__vsync,
    vis: window.__vis,
  }));

/** Baseline and experiment 1: the same 10 s window, with and without a 100 ms block. */
async function steady(browser, label, query, ms = 10000, screenshot) {
  const { context, page } = await openGame(browser, query);
  await page.keyboard.down("ArrowUp"); // fly, so a hitch is visible as a jump
  await sleep(1000);
  const t0 = await pageNow(page);
  await sleep(ms);
  const t1 = await pageNow(page);
  if (screenshot) {
    // capture right after a hitch, so the HUD and the frame-time strip show it
    await page.waitForFunction(() => {
      const f = window.__dogfight.probe.frames.at(-1);
      return f && f[1] > 50;
    });
    await page.screenshot({ path: new URL(screenshot, OUT).pathname });
  }
  const d = await dump(page);
  await context.close();
  const late = d.timerLate.filter(([now]) => now >= t0 && now < t1).map((x) => x[1]);
  const lateSorted = [...late].sort((a, b) => a - b);
  return {
    label,
    query,
    ...frameStats(d.frames, t0, t1),
    timerLateMsP50: quantile(lateSorted, 0.5),
    timerLateMsP99: quantile(lateSorted, 0.99),
    timerLateMsMax: lateSorted.at(-1) ?? 0,
    timerLateOver50: late.filter((x) => x > 50).length,
    series: d.frames.filter(([now]) => now >= t0 && now < t1).map((f) => [f[0] - t0, f[1], f[2]]),
  };
}

/** How evenly a scheduler hits the display's frames: renders per vsync period. */
function pacing(frames, vsync, t0, t1) {
  const v = vsync.filter((t) => t >= t0 && t < t1);
  const renders = frames.filter(([now]) => now >= t0 && now < t1).map((f) => f[0]);
  const hist = { 0: 0, 1: 0, 2: 0, "3+": 0 };
  let j = 0;
  for (let i = 0; i + 1 < v.length; i++) {
    let n = 0;
    while (j < renders.length && renders[j] < v[i + 1]) {
      if (renders[j] >= v[i]) n += 1;
      j += 1;
    }
    hist[n >= 3 ? "3+" : n] += 1;
  }
  const periods = Math.max(1, v.length - 1);
  return { vsyncPeriods: periods, hist, irregularShare: 1 - hist[1] / periods };
}

/** Experiment 2a: rAF vs setInterval while the tab is visible, 10 s. */
async function schedulerRun(browser, scheduler) {
  const query = scheduler === "interval" ? "scheduler=interval" : "";
  const { context, page } = await openGame(browser, query);
  await sleep(1000);
  const t0 = await pageNow(page);
  await sleep(10000);
  const t1 = await pageNow(page);
  const d = await dump(page);
  await context.close();
  return {
    scheduler,
    visible: frameStats(d.frames, t0, t1),
    pacing: pacing(d.frames, d.vsync, t0, t1),
    series: d.frames.filter(([now]) => now >= t0 && now < t1).map((f) => [f[0] - t0, f[1], f[2]]),
  };
}

/** Minimal DevTools-protocol client: Runtime.evaluate in one page. */
async function cdpEval(wsUrl, expression) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
  const reply = await new Promise((resolve) => {
    ws.addEventListener("message", (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id === 1) resolve(msg.result);
    });
    ws.send(
      JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, returnByValue: true },
      }),
    );
  });
  ws.close();
  return reply.result.value;
}

/** Experiment 2b: 2 s visible → 5 s behind another tab → 2 s visible again. */
async function backgroundRun(scheduler) {
  const port = 9333;
  const http = (path, method = "GET") => fetch(`http://127.0.0.1:${port}${path}`, { method });
  const query = scheduler === "interval" ? "&scheduler=interval" : "";
  const args = [
    `--user-data-dir=${mkdtempSync(join(tmpdir(), "dogfight-"))}`,
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1280,800",
    ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    `${BASE}/?probe&sandbox${query}`,
  ];
  const proc = spawn(chromium.executablePath(), args, { stdio: "ignore" });
  try {
    let game;
    for (let i = 0; i < 100 && !game; i++) {
      await sleep(200);
      try {
        game = (await (await http("/json/list")).json()).find((t) => t.url.includes("probe"));
      } catch {
        // DevTools endpoint is not up yet
      }
    }
    const ws = game.webSocketDebuggerUrl;
    await sleep(2000);
    await cdpEval(
      ws,
      `window.__vis = []; document.addEventListener("visibilitychange", () => window.__vis.push([performance.now(), document.visibilityState])); 1`,
    );
    const before = await cdpEval(
      ws,
      "[performance.now(), window.__dogfight.loop.stats.totalSteps]",
    );
    await http("/json/new?about:blank", "PUT"); // a new tab in front of the game
    await sleep(5000);
    await http(`/json/activate/${game.id}`);
    await sleep(2000);
    const d = await cdpEval(
      ws,
      "({ frames: window.__dogfight.probe.frames, vis: window.__vis, now: performance.now(), steps: window.__dogfight.loop.stats.totalSteps })",
    );
    const hid = d.vis.find(([, st]) => st === "hidden")?.[0];
    const shown = d.vis.find(([t, st]) => st === "visible" && t > hid)?.[0];
    const hidden = d.frames.filter(([now]) => now > hid && now < shown);
    const firstAfter = d.frames.find(([now]) => now >= shown);
    return {
      scheduler,
      hiddenMs: shown - hid,
      framesWhileHidden: hidden.length,
      hiddenFrameIntervalsMs: hidden.map((f) => Math.round(f[1])),
      firstFrameAfter: firstAfter
        ? { deltaMs: firstAfter[1], steps: firstAfter[2], afterShownMs: firstAfter[0] - shown }
        : null,
      wallSeconds: (d.now - before[0]) / 1000,
      simSeconds: (d.steps - before[1]) / 60,
      timeline: d.frames.filter(([now]) => now >= before[0]).map((f) => [f[0] - hid, f[1], f[2]]),
    };
  } finally {
    proc.kill();
  }
}

/** Experiment 3: hold thrust for 5 s of simulated time, fixed vs variable, 1× vs throttled CPU. */
async function thrustRun(browser, timestep, throttle) {
  const query = timestep === "variable" ? "timestep=variable" : "";
  const { context, page } = await openGame(browser, query, { throttle });
  await sleep(500);
  const t0 = await pageNow(page);
  await page.keyboard.down("ArrowUp");
  await page.waitForFunction(() => window.__dogfight.probe.thrust?.result, null, {
    timeout: 60000,
  });
  const t1 = await pageNow(page);
  const result = await page.evaluate(() => window.__dogfight.probe.thrust.result);
  const d = await dump(page);
  await context.close();
  const fs = frameStats(d.frames, t0, t1);
  // distance at exactly t = 5.000 s: after ~2.2 s the speed is capped, so back off along it
  const odometerAt5 = result.odometer - result.speed * (result.simTime - 5);
  return {
    timestep,
    throttle,
    ...result,
    odometerAt5,
    framesPerSecond: fs.framesPerSecond,
    frameMsMean: fs.frameMsMean,
    frameMsMax: fs.frameMsMax,
    workMsMax: fs.workMsMax,
  };
}

const browser = await chromium.launch({
  headless: process.env.HEADLESS === "1",
  args: ["--window-size=1280,800"],
});
const results = { date: new Date().toISOString(), userAgent: "", experiments: {} };
{
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  results.userAgent = await p.evaluate(() => navigator.userAgent);
  await ctx.close();
}
mkdirSync(OUT, { recursive: true });

console.log("baseline…");
results.experiments.baseline = await steady(browser, "baseline", "");
console.log("experiment 1 (jank)…");
results.experiments.jank = await steady(
  browser,
  "jank 100 ms / 60 frames",
  "jank=100",
  10000,
  "exp1-jank-hud.png",
);
console.log("experiment 2 (scheduler)…");
results.experiments.scheduler = {
  raf: await schedulerRun(browser, "raf"),
  interval: await schedulerRun(browser, "interval"),
};
results.experiments.background = {
  raf: await backgroundRun("raf"),
  interval: await backgroundRun("interval"),
};
console.log("experiment 3 (timestep)…");
results.experiments.timestep = [];
for (const timestep of ["fixed", "variable"]) {
  for (const throttle of [1, 1, 6, 20]) {
    results.experiments.timestep.push({
      display: "60 Hz",
      ...(await thrustRun(browser, timestep, throttle)),
    });
  }
}
await browser.close();

// The same flight with no frame-rate cap (hundreds of rAF frames per second, like a 240+ Hz display).
const uncapped = await chromium.launch({
  headless: process.env.HEADLESS === "1",
  args: ["--window-size=1280,800", "--disable-frame-rate-limit", "--disable-gpu-vsync"],
});
for (const timestep of ["fixed", "variable"]) {
  results.experiments.timestep.push({
    display: "uncapped",
    ...(await thrustRun(uncapped, timestep, 1)),
  });
}
await uncapped.close();

writeFileSync(new URL("results.json", OUT), `${JSON.stringify(results, null, 2)}\n`);
const short = (o) =>
  JSON.stringify(o, (k, v) =>
    k === "series" || k === "timeline" ? undefined : typeof v === "number" ? +v.toFixed(3) : v,
  );
for (const [k, v] of Object.entries(results.experiments)) console.log(k, short(v));
