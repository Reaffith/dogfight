/**
 * Lab 8, "prove it to yourself" — the terminal and browser experiments, recorded.
 *
 *   npm run build && node server/tools/lab8-experiments.ts      → docs/lab-08/experiments.json
 *
 *  1. kill -TERM with two players in a room: time to exit, exit code, what the clients got.
 *  2. kill -STOP for 3 s, then -CONT, while a bot match runs: what /health and /metrics said.
 *  3. Origin: a page on another origin opens a WebSocket to the server — with the check
 *     (the default) and without it (ALLOWED_ORIGINS=*).
 *  4. Mixed content: an https:// page tries ws:// (and wss://) — what the browser says.
 * (docker stop with `npm start` vs `node` as the command is in scripts/docker-check.sh and the README.)
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer as createHttps } from "node:https";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { WebSocket } from "ws";
import { z } from "zod";

const Health = z.object({
  eventLoopDelayMs: z.object({ p50: z.number(), p99: z.number(), max: z.number() }),
  eventLoopUtilization: z.number(),
});
const Stats = z.object({ matches: z.array(z.object({ overruns: z.number(), ticks: z.number() })) });

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const OUT = `${ROOT}docs/lab-08/`;
mkdirSync(OUT, { recursive: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function startServer(port: number, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ["server/src/main.ts"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      LOG_LEVEL: "info",
      LOG_DIR: mkdtempSync(join(tmpdir(), "df-lab8-")),
      ...env,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines: Record<string, unknown>[] = [];
  child.stdout?.setEncoding("utf8");
  let buf = "";
  child.stdout?.on("data", (d: string) => {
    buf += d;
    let i = buf.indexOf("\n");
    while (i >= 0) {
      try {
        lines.push(JSON.parse(buf.slice(0, i)));
      } catch {
        // not JSON
      }
      buf = buf.slice(i + 1);
      i = buf.indexOf("\n");
    }
  });
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/ready`)).ok) return { child, lines, exited };
    } catch {
      // not yet
    }
    await sleep(100);
  }
  throw new Error("server did not start");
}

function joinAs(port: number, name: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const seen: { shutdownAt?: number; close?: { code: number; at: number } } = {};
  socket.on("open", () =>
    socket.send(JSON.stringify({ v: 1, type: "join", room: "classic-1-1", name })),
  );
  socket.on("message", (d, bin) => {
    if (!bin && JSON.parse(String(d)).type === "shutdown") seen.shutdownAt = performance.now();
  });
  const closed = new Promise<void>((resolve) =>
    socket.on("close", (code) => {
      seen.close = { code, at: performance.now() };
      resolve();
    }),
  );
  socket.on("error", () => {});
  return { socket, seen, closed };
}

const results: Record<string, unknown> = { date: new Date().toISOString(), node: process.version };

// 1. SIGTERM
{
  const srv = await startServer(8101);
  const a = joinAs(8101, "Ann");
  const b = joinAs(8101, "Bo");
  await sleep(800);
  const t0 = performance.now();
  srv.child.kill("SIGTERM");
  const exit = await srv.exited;
  await Promise.all([a.closed, b.closed]);
  results.sigterm = {
    exitAfterMs: Math.round(performance.now() - t0),
    exit,
    clients: [a.seen, b.seen].map((s) => ({
      shutdownMessageAfterMs: s.shutdownAt ? Math.round(s.shutdownAt - t0) : null,
      closeCode: s.close?.code,
      closedAfterMs: s.close ? Math.round(s.close.at - t0) : null,
    })),
    log: srv.lines
      .filter((l) => String(l.msg).startsWith("server.") || l.msg === "matchlog.closed")
      .map((l) => l.msg),
  };
}

// 2. SIGSTOP / SIGCONT
{
  const srv = await startServer(8102);
  const player = joinAs(8102, "Ann");
  await sleep(500);
  await fetch("http://127.0.0.1:8102/api/rooms/classic-1-1/bots", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ count: 7 }),
  });
  await sleep(2000);
  const scrape = async () => {
    const text = await (await fetch("http://127.0.0.1:8102/metrics")).text();
    const get = (name: string) => Number(text.match(new RegExp(`^${name} (\\S+)$`, "m"))?.[1]);
    return {
      elu: get("dogfight_event_loop_utilization"),
      loopDelayP99s: get("dogfight_event_loop_delay_p99_seconds"),
      loopDelayMaxS: get("dogfight_event_loop_delay_max_seconds"),
      tickP99s: get("dogfight_tick_p99_seconds"),
    };
  };
  await scrape();
  await sleep(2000);
  const before = await scrape();
  srv.child.kill("SIGSTOP");
  const t0 = performance.now();
  let duringHealth: string;
  try {
    await fetch("http://127.0.0.1:8102/health", { signal: AbortSignal.timeout(1000) });
    duringHealth = "answered";
  } catch (err) {
    duringHealth = `no answer in 1 s (${err instanceof Error ? err.name : String(err)})`;
  }
  await sleep(3000 - (performance.now() - t0));
  srv.child.kill("SIGCONT");
  const t1 = performance.now();
  const health = Health.parse(await (await fetch("http://127.0.0.1:8102/health")).json());
  const answeredAfterContMs = Math.round(performance.now() - t1);
  const after = await scrape();
  const stats = Stats.parse(await (await fetch("http://127.0.0.1:8102/api/stats")).json());
  results.sigstop = {
    before,
    duringHealth,
    healthAnsweredAfterContMs: answeredAfterContMs,
    healthAfter: {
      eventLoopDelayMs: health.eventLoopDelayMs,
      eventLoopUtilization: health.eventLoopUtilization,
    },
    metricsAfter: after,
    matchAfter: stats.matches.map((m) => ({
      overruns: m.overruns,
      ticks: m.ticks,
    })),
  };
  player.socket.close();
  srv.child.kill("SIGTERM");
  await srv.exited;
}

// 3 + 4: in Chromium
const browser = await chromium.launch();
try {
  // a page on another origin (another port is another origin)
  const foreign = createHttp((_req, res) => {
    res
      .writeHead(200, { "content-type": "text/html" })
      .end("<!doctype html><title>elsewhere</title>");
  }).listen(8104, "127.0.0.1");
  const tryFrom = async (port: number) => {
    const page = await browser.newPage();
    await page.goto("http://localhost:8104/");
    const r = await page.evaluate(
      (url) =>
        new Promise<string>((resolve) => {
          const ws = new WebSocket(url);
          ws.onopen = () => resolve("open");
          ws.onclose = (e) => resolve(`closed ${e.code}`);
        }),
      `ws://127.0.0.1:${port}/ws`,
    );
    await page.close();
    return r;
  };
  const checked = await startServer(8105);
  const open = await startServer(8106, { ALLOWED_ORIGINS: "*" });
  results.origin = {
    from: "http://localhost:8104",
    withCheck: await tryFrom(8105),
    withoutCheck: await tryFrom(8106),
    serverLog: checked.lines.find((l) => l.msg === "ws.rejected"),
  };
  checked.child.kill("SIGTERM");
  open.child.kill("SIGTERM");
  foreign.close();

  // mixed content: an https page (self-signed certificate) and a ws:// URL
  const dir = mkdtempSync(join(tmpdir(), "df-tls-"));
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-keyout",
      join(dir, "key.pem"),
      "-out",
      join(dir, "cert.pem"),
    ],
    { stdio: "ignore" },
  );
  const https = createHttps(
    { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) },
    (_req, res) =>
      res
        .writeHead(200, { "content-type": "text/html" })
        .end("<!doctype html><title>https</title>"),
  ).listen(8443, "127.0.0.1");
  // not 127.0.0.1: loopback counts as "potentially trustworthy" and is exempt from the block
  const lan = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal)?.address;
  const plain = await startServer(8107, { HOST: "0.0.0.0", ALLOWED_ORIGINS: "*" });
  const insecure = `ws://${lan ?? "127.0.0.1"}:8107/ws`;
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const consoleLines: string[] = [];
  page.on("console", (m) => consoleLines.push(m.text()));
  await page.goto("https://localhost:8443/");
  const attempt = await page.evaluate((url) => {
    try {
      const ws = new WebSocket(url);
      return new Promise<string>((resolve) => {
        ws.onopen = () => resolve("open");
        ws.onerror = () => resolve("error event");
      });
    } catch (err) {
      return `threw ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`;
    }
  }, insecure);
  results.mixedContent = {
    page: "https://localhost:8443/",
    url: insecure,
    attempt,
    console: consoleLines,
  };
  await context.close();
  https.close();
  plain.child.kill("SIGTERM");
} finally {
  await browser.close();
}

writeFileSync(`${OUT}experiments.json`, `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results, null, 2));
