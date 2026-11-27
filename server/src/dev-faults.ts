import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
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
const flakyCounters = new Map<string, number>();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Connect-style middleware: Vite's dev server and the Node server both call it this way. */
export type Middleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void | Promise<void>,
) => Promise<void>;

export function devFaults(rootDir: string): Middleware {
  return async (req, res, next) => {
    const url = req.url ?? "/";
    const m = url.match(/^\/__dev\/(delay|status|flaky|corrupt)\/(?:(\d+)\/)?([^?]*)(\?.*)?$/);
    if (!m) return next();
    const [, kind, arg = "0", path = "", query = ""] = m;
    const target = `/${path}${query}`;
    try {
      if (kind === "delay") {
        await sleep(Number(arg));
        req.url = target;
        await next();
        return;
      }
      if (kind === "status") {
        res.statusCode = Number(arg);
        res.end(`${arg} (injected by /__dev/status)`);
        return;
      }
      if (kind === "flaky") {
        const seen = flakyCounters.get(url) ?? 0;
        flakyCounters.set(url, seen + 1);
        if (seen < Number(arg)) {
          res.statusCode = 503;
          res.end("503 (injected by /__dev/flaky)");
          return;
        }
        req.url = target;
        await next();
        return;
      }
      // corrupt
      const file = normalize(join(rootDir, path));
      if (!file.startsWith(normalize(rootDir))) {
        res.statusCode = 400;
        res.end("bad path");
        return;
      }
      const text = await readFile(file, "utf8");
      res.setHeader("content-type", "application/json");
      res.end(text.slice(0, Math.floor(text.length / 2)));
      return;
    } catch (err) {
      res.statusCode = 500;
      res.end(String(err));
    }
  };
}
