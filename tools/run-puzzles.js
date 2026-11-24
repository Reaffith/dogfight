/**
 * Runs tools/puzzles.js in Chromium (each puzzle 10 times, in a fresh page) and writes
 * docs/lab-03/puzzles.json with every distinct order observed.
 *
 *   npm i --no-save playwright && npx playwright install chromium
 *   node tools/run-puzzles.js
 */
import { writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { PUZZLES } from "./puzzles.js";

const browser = await chromium.launch();
const results = [];
for (const p of PUZZLES) {
  const seen = new Map();
  for (let i = 0; i < 10; i++) {
    const page = await browser.newPage();
    await page.setContent("<!doctype html><title>puzzle</title>");
    const out = await page.evaluate(
      (code) =>
        new Promise((done) => {
          const out = [];
          const log = (x) => out.push(String(x));
          new Function("log", code)(log);
          setTimeout(() => done(out), 200);
        }),
      p.code,
    );
    const key = out.join(" ");
    seen.set(key, (seen.get(key) ?? 0) + 1);
    await page.close();
  }
  results.push({ name: p.name, code: p.code.trim(), orders: Object.fromEntries(seen) });
  console.log(p.name, Object.fromEntries(seen));
}
await browser.close();
writeFileSync(
  new URL("../docs/lab-03/puzzles.json", import.meta.url),
  `${JSON.stringify(results, null, 2)}\n`,
);
