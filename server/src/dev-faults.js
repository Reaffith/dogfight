import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";

/**
 * Development-only fault injection for the asset pipeline (Lab 3, failure gallery). Prefixing a URL
 * with one of these routes changes how it is served:
 *
 *   /__dev/delay/<ms>/<path>    serve <path> after <ms> milliseconds (slow network)
 *   /__dev/status/<code>/<path> answer with HTTP <code> instead of the file
 *   /__dev/flaky/<n>/<path>     503 for the first <n> requests of this exact URL, then the file
 *   /__dev/corrupt/<path>       the first half of the file only (broken JSON)
 *
 * Mounted by the Vite dev server and by the Node server when DEV_FAULTS=1; never in production.
 */
const flakyCounters = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function devFaults(rootDir) {
  return async (req, res, next) => {
    const m = req.url.match(/^\/__dev\/(delay|status|flaky|corrupt)\/(?:(\d+)\/)?([^?]*)(\?.*)?$/);
    if (!m) return next();
    const [, kind, arg, path, query = ""] = m;
    const target = `/${path}${query}`;
    try {
      if (kind === "delay") {
        await sleep(Number(arg));
        req.url = target;
        return next();
      }
      if (kind === "status") {
        res.statusCode = Number(arg);
        return res.end(`${arg} (injected by /__dev/status)`);
      }
      if (kind === "flaky") {
        const seen = flakyCounters.get(req.url) ?? 0;
        flakyCounters.set(req.url, seen + 1);
        if (seen < Number(arg)) {
          res.statusCode = 503;
          return res.end("503 (injected by /__dev/flaky)");
        }
        req.url = target;
        return next();
      }
      // corrupt
      const file = normalize(join(rootDir, path));
      if (!file.startsWith(normalize(rootDir))) {
        res.statusCode = 400;
        return res.end("bad path");
      }
      const text = await readFile(file, "utf8");
      res.setHeader("content-type", "application/json");
      return res.end(text.slice(0, Math.floor(text.length / 2)));
    } catch (err) {
      res.statusCode = 500;
      return res.end(String(err));
    }
  };
}
