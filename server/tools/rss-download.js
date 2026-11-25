/**
 * Lab 4, M3: does the replay endpoint respect backpressure? Downloads a big match log through a
 * throttled connection and samples the server's rss (from /health) every 200 ms.
 *
 * Each run starts a fresh server process (node src/main.js, DEMO_ENDPOINTS=1) so the runs don't
 * share heap or freed-but-not-returned memory. Modes of GET /api/replays/:id?mode=…
 *   pipeline        pipeline(createReadStream(file), res) — the real endpoint
 *   readfile        res.end(await readFile(file)) — the whole file in memory first
 *   nobackpressure  readStream.on("data", c => res.write(c)) — write()'s `false` ignored
 * Clients:
 *   curl            curl --limit-rate (stops reading the socket → TCP window closes)
 *   devtools        Chromium with Network.emulateNetworkConditions (DevTools throttling);
 *                   needs `npm i --no-save playwright && npx playwright install chromium`
 *
 *   node tools/make-big-log.js 200 /tmp/biglogs
 *   node tools/rss-download.js /tmp/biglogs [rateMB=10] [runs=pipeline:curl,readfile:curl,…]
 * Writes ../docs/lab-04/rss.json.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const LOG_DIR = process.argv[2] ?? "/tmp/biglogs";
const RATE_MB = Number(process.argv[3] ?? 10);
const RUNS = (
  process.argv[4] ?? "pipeline:curl,pipeline:devtools,readfile:curl,nobackpressure:curl"
).split(",");
const FILE = join(LOG_DIR, "big-match.ndjson");
const SIZE = statSync(FILE).size;
const OUT = new URL("../../docs/lab-04/", import.meta.url);
const MAIN = fileURLToPath(new URL("../src/main.js", import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  const child = spawn(process.execPath, [MAIN], {
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", LOG_DIR, DEMO_ENDPOINTS: "1" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const port = await new Promise((resolve, reject) => {
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (line.includes('"listening"')) resolve(new URL(JSON.parse(line).url).port);
    });
    child.once("exit", (code) => reject(new Error(`server exited with ${code}`)));
  });
  return { child, base: `http://127.0.0.1:${port}` };
}

async function downloadWithCurl(url) {
  const curl = spawn("curl", [
    "-s",
    "-o",
    process.platform === "win32" ? "NUL" : "/dev/null",
    "--limit-rate",
    `${RATE_MB}M`,
    url,
  ]);
  const [code] = await once(curl, "exit");
  if (code !== 0) throw new Error(`curl exited with ${code}`);
}

let browser;
async function downloadWithDevtools(base, url) {
  const { chromium } = await import("playwright");
  browser ??= await chromium.launch();
  const page = await browser.newPage();
  await page.goto(`${base}/health`);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 20,
    downloadThroughput: RATE_MB * 1024 * 1024,
    uploadThroughput: 1024 * 1024,
  });
  const bytes = await page.evaluate(async (u) => {
    const res = await fetch(u, { cache: "no-store" });
    const reader = res.body.getReader();
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return n;
      n += value.length; // read and drop: the page keeps nothing
    }
  }, url);
  await page.close();
  if (bytes !== SIZE) throw new Error(`got ${bytes} of ${SIZE} bytes`);
}

const results = {
  file: "big-match.ndjson",
  bytes: SIZE,
  rateMBps: RATE_MB,
  node: process.version,
  runs: [],
};
for (const run of RUNS) {
  const [mode, client] = run.split(":");
  const { child, base } = await startServer();
  const health = async () => (await (await fetch(`${base}/health`)).json()).memory;
  const samples = [];
  const t0 = performance.now();
  let downloading = true;
  let doneAt = Number.POSITIVE_INFINITY;
  const sampler = (async () => {
    while (downloading || performance.now() - doneAt < 2000) {
      const m = await health();
      samples.push({
        t: +((performance.now() - t0) / 1000).toFixed(2),
        rss: m.rss,
        external: m.external,
      });
      await sleep(200);
    }
  })();
  await sleep(1000); // a second of idle baseline
  const url = `${base}/api/replays/big-match?mode=${mode}`;
  const start = performance.now();
  if (client === "devtools") await downloadWithDevtools(base, url);
  else await downloadWithCurl(url);
  const seconds = (performance.now() - start) / 1000;
  doneAt = performance.now();
  downloading = false;
  await sampler;
  child.kill("SIGTERM");
  await once(child, "exit");
  const base0 = samples[0].rss;
  const peak = Math.max(...samples.map((s) => s.rss));
  const summary = {
    mode,
    client,
    seconds: +seconds.toFixed(1),
    throughputMBps: +(SIZE / 1024 / 1024 / seconds).toFixed(2),
    rssStartMB: +(base0 / 2 ** 20).toFixed(1),
    rssPeakMB: +(peak / 2 ** 20).toFixed(1),
    growthMB: +((peak - base0) / 2 ** 20).toFixed(1),
    samples,
  };
  results.runs.push(summary);
  const { samples: _, ...line } = summary;
  console.log(JSON.stringify(line));
}
await browser?.close();
mkdirSync(OUT, { recursive: true });
writeFileSync(new URL("rss.json", OUT), `${JSON.stringify(results, null, 1)}\n`);
