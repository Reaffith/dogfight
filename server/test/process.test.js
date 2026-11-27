import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { describe, test } from "vitest";
import { joined, makeTree, sleep } from "./helpers.ts";

const MAIN = join(import.meta.dirname, "..", "src", "main.ts");

/** Runs `node src/main.ts` as a real process and waits until it logs "listening". */
async function spawnServer(env = {}) {
  const tree = makeTree();
  const child = spawn(process.execPath, [MAIN], {
    env: {
      ...process.env,
      PORT: "0",
      HOST: "127.0.0.1",
      STATIC_DIR: tree.pub,
      LOG_DIR: tree.logs,
      LOG_LEVEL: "info", // "listening" is an info line
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = [];
  const exited = once(child, "exit").then(([code, signal]) => ({ code, signal }));
  let stderr = "";
  child.stderr.on("data", (d) => {
    stderr += d;
  });
  const listening = new Promise((resolve, reject) => {
    createInterface({ input: child.stdout }).on("line", (line) => {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        return; // not a log line
      }
      lines.push(entry);
      if (entry.msg === "server.listening") resolve(new URL(entry.url).port);
    });
    exited.then(({ code }) => reject(new Error(`exited with ${code}: ${stderr}`)));
  });
  const port = await listening;
  return {
    child,
    tree,
    lines,
    exited,
    stderr: () => stderr,
    url: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
  };
}

const signals = process.platform === "win32" ? "POSIX signals are emulated on Windows" : false;

describe("the server process", () => {
  test("SIGTERM: clients get `shutdown` and 1001, match logs are flushed, exit code 0, in < 10 s", {
    skip: signals,
  }, async () => {
    const srv = await spawnServer();
    const a = await joined(srv.wsUrl, "classic-1-1", "Ann");
    const b = await joined(srv.wsUrl, "classic-1-1", "Bo");
    a.send({ type: "chat", text: "last words" });
    await b.next("chat");

    const t0 = performance.now();
    srv.child.kill("SIGTERM");
    const [closeA, closeB, exit] = await Promise.all([a.closed, b.closed, srv.exited]);
    const ms = performance.now() - t0;
    assert.equal(closeA.code, 1001);
    assert.equal(closeB.code, 1001);
    assert.equal((await a.next("shutdown")).reason, "the server is restarting");
    assert.deepEqual(exit, { code: 0, signal: null });
    assert.ok(ms < 10_000, `exited after ${ms.toFixed(0)} ms`);

    const msgs = srv.lines.map((l) => l.msg);
    for (const m of ["server.shutdown", "matchlog.closed", "server.closed", "server.bye"])
      assert.ok(msgs.includes(m), m);
    // pino lines: ISO time, level as a word, the room and player on the events that have them
    const joinedLine = srv.lines.find((l) => l.msg === "player.joined");
    assert.equal(joinedLine.level, "info");
    assert.equal(joinedLine.roomId, "classic-1-1");
    assert.match(joinedLine.playerId, /^[0-9a-f]{8}$/);
    assert.match(joinedLine.time, /^\d{4}-\d\d-\d\dT/);
    const [file] = readdirSync(srv.tree.logs);
    const events = readFileSync(join(srv.tree.logs, file), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.deepEqual(
      events.map((e) => e.type),
      ["join", "join", "chat", "leave", "leave"],
    );
    assert.equal(events.at(-1).reason, "server shutdown");
  });

  test("a bad configuration stops the process with exit code 2 and says why", async () => {
    await assert.rejects(spawnServer({ PORT: "eighty", MAX_PAYLOAD: "1" }), (err) => {
      assert.match(err.message, /exited with 2/);
      assert.match(err.message, /PORT must be an integer/);
      assert.match(err.message, /MAX_PAYLOAD must be an integer/);
      return true;
    });
  });

  test("a 300 ms busy handler freezes every other client for 300 ms", async () => {
    const srv = await spawnServer({ DEMO_ENDPOINTS: "1" });
    try {
      const a = await joined(srv.wsUrl, "classic-1-1", "Ann");
      const rtt = async () => {
        const t0 = performance.now();
        a.send({ type: "chat", text: "ping" });
        await a.next("chat");
        return performance.now() - t0;
      };
      const calm = await rtt();
      await fetch(`${srv.url}/health?reset`);
      // After reset() the histogram's first sample only sets its baseline: a block that starts
      // before the next 10 ms sample is lost. Flaky 1 run in 5 (Lab 7 found it under Vitest; the
      // Lab 5 code does the same) — so give it a few samples first.
      await sleep(50);
      const slow = fetch(`${srv.url}/api/slow?ms=300`);
      await sleep(30);
      const blocked = await rtt();
      await slow;
      await sleep(30);
      const health = await (await fetch(`${srv.url}/health`)).json();
      assert.ok(calm < 100, `calm round trip ${calm.toFixed(1)} ms`);
      assert.ok(blocked > 200, `round trip during the busy loop ${blocked.toFixed(1)} ms`);
      assert.ok(
        health.eventLoopDelayMs.max >= 250,
        `loop delay max ${health.eventLoopDelayMs.max}`,
      );
      a.socket.close();
    } finally {
      srv.child.kill("SIGKILL");
      await srv.exited;
    }
  });
});
