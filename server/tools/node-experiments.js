/**
 * Lab 4 "Prove it to yourself", as a script that records what happened.
 *   node tools/node-experiments.js     → ../docs/lab-04/experiments.json
 * 1. nextTick / promise / setTimeout(0) / setImmediate order — from the main module, ×20 runs,
 *    and from inside an I/O callback.
 * 2. emit("error") without and with a listener.
 * 3. An endless Readable into a slow Writable: pipeline vs. a loop that ignores write()'s return.
 * 4. Buffer vs string length; readUInt16BE.
 * 5. ws maxPayload: 1024 on the server, 2 KB from the client — which events fire where.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { WebSocket, WebSocketServer } from "ws";

const OUT = new URL("../../docs/lab-04/", import.meta.url);
const ROOT = new URL("../../", import.meta.url).href; // stack traces become repo-relative
const tidy = (line) => line.replaceAll(ROOT, "");
const node = (code) =>
  spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
const results = { node: process.version };

// 1 ─ ordering
const ORDER = `setTimeout(()=>console.log('t'),0); setImmediate(()=>console.log('i')); process.nextTick(()=>console.log('n')); Promise.resolve().then(()=>console.log('p'))`;
const counts = {};
for (let i = 0; i < 20; i++) {
  // CommonJS (-e without --input-type) is what the manual's one-liner runs as
  const out = execFileSync(process.execPath, ["-e", ORDER], { encoding: "utf8" })
    .trim()
    .split("\n")
    .join(" ");
  counts[out] = (counts[out] ?? 0) + 1;
}
const inIo = {};
for (let i = 0; i < 20; i++) {
  const out = execFileSync(
    process.execPath,
    ["-e", `require('fs').readFile(__filename, () => { ${ORDER} })`],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .join(" ");
  inIo[out] = (inIo[out] ?? 0) + 1;
}
results.ordering = { mainModule: counts, insideIoCallback: inIo };

// 2 ─ "error" without a listener
const noListener = node(
  `import { EventEmitter } from "node:events"; new EventEmitter().emit("error", new Error("boom")); console.log("still alive");`,
);
const withListener = node(
  `import { EventEmitter } from "node:events"; const e = new EventEmitter(); e.on("error", (err) => console.log("handled:", err.message)); e.emit("error", new Error("boom")); console.log("still alive");`,
);
results.emitterError = {
  noListener: {
    exitCode: noListener.status,
    stdout: noListener.stdout.trim(),
    stderr: noListener.stderr.trim().split("\n").slice(0, 6).map(tidy),
  },
  withListener: { exitCode: withListener.status, stdout: withListener.stdout.trim().split("\n") },
};

// 3 ─ backpressure: rss over 3 s
async function flood(respect) {
  const source = Readable.from(
    (function* () {
      for (let i = 0; ; i++) yield Buffer.alloc(65536, i & 0xff);
    })(),
  );
  let written = 0;
  const sink = new Writable({
    highWaterMark: 65536,
    write(chunk, _enc, cb) {
      written += chunk.length;
      setTimeout(cb, 100); // a disk (or a client) that takes 100 ms per chunk
    },
  });
  const rss = [];
  const t0 = performance.now();
  const sample = setInterval(() => {
    rss.push([
      +((performance.now() - t0) / 1000).toFixed(1),
      +(process.memoryUsage().rss / 2 ** 20).toFixed(0),
    ]);
  }, 250);
  const stop = AbortSignal.timeout(3000);
  if (respect) {
    await pipeline(source, sink, { signal: stop }).catch(() => {});
  } else {
    // the hand-rolled loop: write() returns false after 64 KB, and we keep going anyway
    // (for await over Readable.from(generator) only ever waits on microtasks, so the timers —
    // the sampler, the 3 s abort, and the sink's own setTimeout callbacks — never get a turn:
    // the loop has to check the clock and sample memory itself)
    let n = 0;
    for await (const chunk of source) {
      sink.write(chunk);
      if (++n % 512 === 0) {
        const t = (performance.now() - t0) / 1000;
        rss.push([+t.toFixed(2), +(process.memoryUsage().rss / 2 ** 20).toFixed(0)]);
        if (t > 3 || process.memoryUsage().rss > 1.5 * 2 ** 30) break;
      }
    }
    sink.destroy();
  }
  clearInterval(sample);
  const buffered = sink.writableLength;
  const seconds = +((performance.now() - t0) / 1000).toFixed(2);
  global.gc?.();
  return {
    respect,
    seconds,
    writtenMB: +(written / 2 ** 20).toFixed(1),
    rssMB: rss,
    bufferedAtEndMB: +(buffered / 2 ** 20).toFixed(0),
  };
}
results.backpressure = { pipeline: await flood(true), ignoringWrite: await flood(false) };

// 4 ─ Buffers
results.buffers = {
  stringLength: "привіт".length,
  bufferLength: Buffer.from("привіт").length,
  utf8Bytes: [...Buffer.from("при")].map((b) => b.toString(16)),
  readUInt16BE: Buffer.from([0xff, 0x00]).readUInt16BE(0),
  readUInt16LE: Buffer.from([0xff, 0x00]).readUInt16LE(0),
};

// 5 ─ ws maxPayload
results.maxPayload = await new Promise((resolve) => {
  const events = [];
  const server = createServer();
  const wss = new WebSocketServer({ server, maxPayload: 1024 });
  wss.on("connection", (socket) => {
    socket.on("message", (d) => {
      events.push(`server message ${d.length} B`);
      socket.send(d); // echo
    });
    socket.on("error", (err) =>
      events.push(`server socket error: ${err.constructor.name} ${err.code} "${err.message}"`),
    );
    socket.on("close", (code) => events.push(`server close ${code}`));
  });
  server.listen(0, "127.0.0.1", () => {
    const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    client.on("message", (d) => {
      events.push(`client echo ${d.length} B`);
      client.send("x".repeat(2048));
    });
    client.on("error", (err) => events.push(`client error ${err.message}`));
    client.on("close", (code, reason) => {
      events.push(`client close ${code} "${reason}"`);
      setTimeout(() => {
        server.close();
        resolve(events);
      }, 50);
    });
    client.on("open", () => client.send("x".repeat(512)));
  });
});

mkdirSync(OUT, { recursive: true });
writeFileSync(new URL("experiments.json", OUT), `${JSON.stringify(results, null, 1)}\n`);
console.log(
  JSON.stringify(results, (k, v) => (k === "rssMB" ? v.filter((_, i) => i % 3 === 0) : v), 1),
);
