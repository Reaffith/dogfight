import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { errorCode } from "./log/replay.ts";

/**
 * Lab 8: the page may talk to its own origin only — fetch, the WebSocket ('self' covers wss:// to the
 * same host), workers — and may not be framed by another site. Inline styles stay (index.html has a
 * <style> block); there are no inline scripts.
 */
const CSP = [
  "default-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const MIME: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".ndjson": "application/x-ndjson",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * Resolves a URL path inside `root`, or returns null if it would escape it. `new URL()` already
 * collapses "/../" and "%2e%2e", but an encoded slash ("..%2f..%2fetc%2fpasswd") only becomes a
 * path separator after decoding — so the check is done on the decoded, resolved file path.
 */
export function safeJoin(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null; // malformed escape
  }
  if (decoded.includes("\0")) return null;
  const file = resolve(root, `.${decoded}`);
  return file === root || file.startsWith(root + sep) ? file : null;
}

/**
 * Serves the built client. Hashed files under /assets/ are cached forever, index.html never.
 * A missing path *with* an extension is a real 404 — not index.html with 200, which is what broke
 * the sprite loader in Lab 3; a path without one falls back to index.html (client-side routes).
 */
export async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  root: string,
): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" }).end();
    return;
  }
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  const rootDir = resolve(root);
  let file = safeJoin(rootDir, pathname);
  if (!file) {
    res.writeHead(400, { "content-type": "text/plain" }).end("bad path");
    return;
  }
  let info = await stat(file).catch(() => null);
  if (info?.isDirectory()) {
    file = join(file, "index.html");
    info = await stat(file).catch(() => null);
  }
  if (!info && !extname(pathname)) {
    file = join(rootDir, "index.html");
    info = await stat(file).catch(() => null);
  }
  if (!info?.isFile()) {
    res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    return;
  }
  const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
  const immutable = /[\\/]assets[\\/]index-[\w-]+\.(js|css)$/.test(file);
  const html = type.startsWith("text/html");
  res.writeHead(200, {
    ...(html ? { "content-security-policy": CSP, "referrer-policy": "no-referrer" } : {}),
    "content-type": type,
    "content-length": info.size,
    "cache-control": type.startsWith("text/html")
      ? "no-cache"
      : immutable
        ? "public, max-age=31536000, immutable"
        : "public, max-age=300",
    "x-content-type-options": "nosniff",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  try {
    await pipeline(createReadStream(file), res);
  } catch (err) {
    if (errorCode(err) !== "ERR_STREAM_PREMATURE_CLOSE") throw err; // the client went away mid-file: fine
  }
}
