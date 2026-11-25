/**
 * Lab 3 measurements: concurrent vs sequential asset loading, and the failure gallery.
 * Writes docs/lab-03/loading.json and docs/lab-03/fault-*.png.
 *
 *   npm run build && npx vite preview --port 4173 --strictPort   (in another terminal; since Lab 4
 *   the Node server works too: DEV_FAULTS=1 npm start → node tools/measure-loading.js http://localhost:8080)
 *   npm i --no-save playwright && npx playwright install chromium
 *   node tools/measure-loading.js [http://localhost:4173]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.argv[2] ?? "http://localhost:4173";
const OUT = new URL("../docs/lab-03/", import.meta.url);
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
async function open(query) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/?probe&${query}`);
  return { page, errors };
}
const settled = (page, timeout = 30000) =>
  page.waitForFunction(() => window.__dogfight?.probe.loadReport, null, { timeout });
const loadState = (page) =>
  page.evaluate(() => {
    const { app } = window.__dogfight;
    return {
      screen: app.screen,
      phase: app.load.phase,
      message: app.load.message,
      elapsedMs: Math.round(app.load.elapsed),
      notice: app.notice,
      items: app.load.items.map((i) => ({
        url: i.url,
        status: i.status,
        attempts: i.attempts,
        ms: Math.round(i.ms),
      })),
    };
  });

// ---------------------------------------------------------------- sequential vs concurrent
const timing = [];
for (const latency of [0, 200]) {
  for (const mode of ["concurrent", "sequential"]) {
    const runs = [];
    for (let i = 0; i < 3; i++) {
      const { page } = await open(
        `latency=${latency}${mode === "sequential" ? "&sequential" : ""}`,
      );
      await settled(page);
      runs.push(await page.evaluate(() => window.__dogfight.probe.loadReport.ms));
      await page.close();
    }
    timing.push({
      latency,
      mode,
      runs: runs.map(Math.round),
      median: Math.round(runs.sort((a, b) => a - b)[1]),
    });
    console.log(timing.at(-1));
  }
}

// ---------------------------------------------------------------- failure gallery
const gallery = {};
async function shot(name, query, { until, after, settle = 400 } = {}) {
  const { page, errors } = await open(query);
  if (until) await page.waitForFunction(until, null, { timeout: 30000, polling: 10 });
  else await settled(page);
  await page.waitForTimeout(settle);
  await page.screenshot({ path: new URL(`fault-${name}.png`, OUT).pathname });
  const state = await loadState(page);
  if (after) state.after = await after(page);
  state.pageErrors = errors;
  gallery[name] = state;
  console.log(name, state.phase, state.message || state.notice);
  await page.close();
}

// 404 on an optional sprite sheet: the game still starts (vector fallback), a notice says why
await shot("404", "fault=404&autostart", {
  until: () => window.__dogfight?.app.screen === "playing" && window.__dogfight.world.time > 1,
});
// the same file missing on an SPA host: 200 + index.html instead of a 404
await shot("spa", "fault=spa&autostart", {
  until: () => window.__dogfight?.app.screen === "playing" && window.__dogfight.world.time > 1,
});
// a required file never answers: per-attempt timeout, 3 attempts with backoff, then Retry
await shot("timeout", "fault=timeout");
// the load is cancelled mid-way; Retry starts a fresh load that succeeds
await shot("abort", "fault=abort&latency=300", {
  after: async (page) => {
    await page.click("#overlay button");
    await page.waitForFunction(() => window.__dogfight.app.screen === "lobby", null, {
      timeout: 15000,
    });
    return { afterRetry: await page.evaluate(() => window.__dogfight.app.screen) };
  },
});
// truncated JSON: SyntaxError, not retried (it would fail the same way), Retry button
await shot("badjson", "fault=badjson");
// 503 twice, then OK: the backoff retries recover without the player noticing
await shot("flaky", "fault=flaky&latency=150", {
  settle: 0,
  until: () => /retry #2/.test(window.__dogfight?.app.load.message ?? ""),
  after: async (page) => {
    await page.waitForFunction(() => window.__dogfight.app.screen === "lobby", null, {
      timeout: 15000,
    });
    return {
      finalScreen: await page.evaluate(() => window.__dogfight.app.screen),
      ships: await page.evaluate(() =>
        window.__dogfight.app.load.items.find((i) => i.id === "ships.img"),
      ),
    };
  },
});
// lobby: the rooms API never answers in time
{
  const { page } = await open("lobbyFault=slow");
  await page.waitForSelector(".status.error", { timeout: 15000 });
  await page.screenshot({ path: new URL("fault-lobby-timeout.png", OUT).pathname });
  gallery["lobby-timeout"] = { status: await page.textContent(".status") };
  console.log("lobby-timeout", gallery["lobby-timeout"].status);
  await page.close();
}

await browser.close();
writeFileSync(
  new URL("loading.json", OUT),
  `${JSON.stringify({ date: new Date().toISOString(), timing, gallery }, null, 2)}\n`,
);
