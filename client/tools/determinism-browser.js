/**
 * Lab 5: the same code in two engines — Node 22 and Chromium (through Playwright). Serves shared/
 * over a throwaway HTTP server, imports shared/src/net/crossengine.js in the page and in Node, and
 * compares (1) the ship physics alone, (2) the whole scripted match tick by tick, (3) seven Math
 * functions on 20 000 arguments, bit for bit.
 *
 *   npm i --no-save playwright && npx playwright install chromium
 *   node client/tools/determinism-browser.js     → docs/lab-05/determinism.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { integrateRun, mathFingerprints, worldHashes } from "@dogfight/shared/net/crossengine.js";
import { chromium } from "playwright";

const SHARED = fileURLToPath(new URL("../../shared/", import.meta.url));
const OUT = new URL("../../docs/lab-05/determinism.json", import.meta.url);
const PAGE = `<!doctype html><script type="module">
import { integrateRun, mathFingerprints, worldHashes } from "/src/net/crossengine.js";
window.result = { integrate: integrateRun(1000), world: worldHashes(5000), math: mathFingerprints() };
</script>`;

const server = createServer((req, res) => {
  if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end(PAGE);
  const file = normalize(join(SHARED, decodeURIComponent(req.url)));
  if (!file.startsWith(SHARED) || extname(file) !== ".js") return res.writeHead(404).end();
  try {
    res.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/`);
await page.waitForFunction(() => window.result, null, { timeout: 60_000 });
const chrome = await page.evaluate(() => window.result);
const chromeVersion = browser.version();
await browser.close();
server.close();

const node = { integrate: integrateRun(1000), world: worldHashes(5000), math: mathFingerprints() };
const firstDiff = node.world.perTick.findIndex((h, i) => h !== chrome.world.perTick[i]);
const math = {};
for (const [name, values] of Object.entries(node.math)) {
  const differ = values.filter((v, i) => !Object.is(v, chrome.math[name][i]));
  math[name] = { compared: values.length, differ: differ.length };
}
const result = {
  node: process.version,
  chromium: chromeVersion,
  integrate1000: {
    node: node.integrate.hash,
    chromium: chrome.integrate.hash,
    identical: node.integrate.hash === chrome.integrate.hash,
    positionDifferencePx: Math.hypot(
      node.integrate.state[0] - chrome.integrate.state[0],
      node.integrate.state[1] - chrome.integrate.state[1],
    ),
  },
  world5000: {
    node: node.world.final,
    chromium: chrome.world.final,
    identical: node.world.final === chrome.world.final,
    firstDifferentTick: firstDiff < 0 ? null : firstDiff + 1,
    ticksIdentical: firstDiff < 0 ? 5000 : firstDiff,
  },
  math,
};
writeFileSync(OUT, `${JSON.stringify(result, null, 1)}\n`);
console.log(JSON.stringify(result, null, 1));
