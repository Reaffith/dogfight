/**
 * Writes a synthetic match log of a given size — the input for the backpressure experiment.
 * Built with the same NdjsonEncoder + pipeline as the real match log, so it is also a stress test
 * of that code path: the generator is pulled only as fast as the disk accepts.
 *
 *   node tools/make-big-log.js [MB=200] [LOG_DIR=logs]   →   LOG_DIR/big-match.ndjson
 */
import { createWriteStream, mkdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { NdjsonEncoder } from "../src/log/matchlog.js";

const mb = Number(process.argv[2] ?? 200);
const dir = resolve(process.argv[3] ?? "logs");
mkdirSync(dir, { recursive: true });
const file = join(dir, "big-match.ndjson");

function* events(bytes) {
  let written = 0;
  let t = Date.parse("2026-11-26T18:00:00Z");
  const names = ["Taras", "Olena", "Bot-1", "Bot-2"];
  for (let i = 0; written < bytes; i++) {
    t += 16;
    const who = names[i % names.length];
    const event =
      i % 50 === 0
        ? { t, room: "classic-1-1", type: "chat", from: { id: `p${i % 4}`, name: who }, text: "gg" }
        : {
            t,
            room: "classic-1-1",
            type: "state",
            tick: i,
            ships: names.map((name, k) => ({
              id: `p${k}`,
              name,
              x: +(400 + 300 * Math.sin(i / 90 + k)).toFixed(2),
              y: +(300 + 200 * Math.cos(i / 70 + k)).toFixed(2),
              a: +((i / 40 + k) % 6.283).toFixed(3),
              hp: 3 - ((i >> 9) % 3),
            })),
          };
    written += JSON.stringify(event).length + 1;
    yield event;
  }
}

const t0 = performance.now();
await pipeline(
  Readable.from(events(mb * 1024 * 1024)),
  new NdjsonEncoder(),
  createWriteStream(file),
);
const size = statSync(file).size;
console.log(
  `${file}: ${(size / 1024 / 1024).toFixed(1)} MB in ${((performance.now() - t0) / 1000).toFixed(1)} s, ` +
    `peak rss ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB`,
);
