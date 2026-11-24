import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ContentTypeError,
  fetchJson,
  fetchOk,
  HttpError,
  isRetriable,
  LoadError,
  loadAll,
  withRetry,
} from "../src/assets/loader.js";

/** A fetch stand-in: `script(url, n)` returns { status, body, type, delay, hang } for the n-th call. */
function fakeFetch(script) {
  const calls = new Map();
  const fn = (url, { signal } = {}) => {
    const n = (calls.get(url) ?? 0) + 1;
    calls.set(url, n);
    const r = script(url, n);
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      if (r.hang) {
        // AbortSignal.timeout's timer doesn't keep Node's event loop alive (it is unref'd);
        // a real pending request would, so the stand-in holds a timer while it "hangs".
        const keepAlive = setTimeout(() => {}, 60_000);
        signal?.addEventListener("abort", () => clearTimeout(keepAlive), { once: true });
        return;
      }
      setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        if (r.network) return reject(new TypeError("fetch failed"));
        resolve(
          new Response(r.body ?? "", {
            status: r.status ?? 200,
            headers: { "content-type": r.type ?? "application/json" },
          }),
        );
      }, r.delay ?? 0);
    });
  };
  fn.calls = calls;
  return fn;
}
const noWait = () => Promise.resolve();

test("fetch resolves on 404; fetchOk turns it into an HttpError with the status", async () => {
  const f = fakeFetch(() => ({ status: 404, body: "nope" }));
  const res = await f("/x");
  assert.equal(res.ok, false); // the platform: a 404 is a fulfilled promise
  await assert.rejects(
    fetchOk("/x", { fetchImpl: f }),
    (e) => e instanceof HttpError && e.status === 404,
  );
});

test("fetchJson: the body is a second step and can fail on its own (bad JSON → SyntaxError)", async () => {
  const good = fakeFetch(() => ({ body: '{"a":1}' }));
  assert.deepEqual(await fetchJson("/a.json", { fetchImpl: good }), { a: 1 });
  const bad = fakeFetch(() => ({ body: '{"a":' }));
  await assert.rejects(fetchJson("/a.json", { fetchImpl: bad }), SyntaxError);
});

test("an SPA host answering a missing image with 200 + index.html is caught by the content-type check", async () => {
  const f = fakeFetch(() => ({ body: "<!doctype html>", type: "text/html" }));
  await assert.rejects(
    fetchOk("/missing.png", { fetchImpl: f, expect: "image/" }),
    ContentTypeError,
  );
});

test("what is retriable: network errors, timeouts, 5xx, 408, 429 — not 4xx, bad JSON or aborts", () => {
  assert.equal(isRetriable(new TypeError("fetch failed")), true);
  assert.equal(isRetriable(new DOMException("t", "TimeoutError")), true);
  assert.equal(isRetriable(new HttpError("/", 503)), true);
  assert.equal(isRetriable(new HttpError("/", 429)), true);
  assert.equal(isRetriable(new HttpError("/", 404)), false);
  assert.equal(isRetriable(new HttpError("/", 403)), false);
  assert.equal(isRetriable(new SyntaxError("bad")), false);
  assert.equal(isRetriable(new DOMException("a", "AbortError")), false);
  assert.equal(isRetriable(new ContentTypeError("/", "image/", "text/html")), false);
});

test("withRetry: 503, 503, 200 → succeeds on the third attempt with exponential, jittered waits", async () => {
  const f = fakeFetch((_url, n) => (n < 3 ? { status: 503 } : { body: '{"ok":true}' }));
  const waits = [];
  const value = await withRetry(({ signal }) => fetchJson("/m.json", { signal, fetchImpl: f }), {
    attempts: 3,
    baseMs: 250,
    maxMs: 400,
    random: () => 0.999,
    wait: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  });
  assert.deepEqual(value, { ok: true });
  assert.deepEqual(waits, [250, 400]); // 250·2⁰, then 250·2¹ = 500 capped at maxMs; ×random ≈ 1
});

test("withRetry: a 404 is not retried", async () => {
  const f = fakeFetch(() => ({ status: 404 }));
  await assert.rejects(
    withRetry(({ signal }) => fetchOk("/x", { signal, fetchImpl: f }), { wait: noWait }),
    HttpError,
  );
  assert.equal(f.calls.get("/x"), 1);
});

test("withRetry: each attempt gets its own timeout; timeouts are retried, then given up", async () => {
  const f = fakeFetch(() => ({ hang: true }));
  const t0 = performance.now();
  await assert.rejects(
    withRetry(({ signal }) => fetchOk("/slow", { signal, fetchImpl: f }), {
      attempts: 3,
      timeoutMs: 30,
      wait: noWait,
    }),
    (e) => e.name === "TimeoutError",
  );
  assert.equal(f.calls.get("/slow"), 3);
  assert.ok(performance.now() - t0 >= 85);
});

test("withRetry: aborting during the backoff wait stops immediately", async () => {
  const f = fakeFetch(() => ({ status: 503 }));
  const c = new AbortController();
  const p = withRetry(({ signal }) => fetchOk("/x", { signal, fetchImpl: f }), {
    attempts: 5,
    baseMs: 5000,
    random: () => 1,
    signal: c.signal,
  });
  setTimeout(() => c.abort(new DOMException("player left", "AbortError")), 20);
  const t0 = performance.now();
  await assert.rejects(p, (e) => e.name === "AbortError");
  assert.ok(performance.now() - t0 < 1000);
  assert.equal(f.calls.get("/x"), 1);
});

function manifest(n, required = true) {
  return {
    assets: Array.from({ length: n }, (_, i) => ({
      id: `a${i}`,
      type: "t",
      url: `/a${i}`,
      required,
    })),
  };
}
const delayLoader = (ms, signalsSeen = []) => ({
  t: (url, { signal }) =>
    new Promise((resolve, reject) => {
      signalsSeen.push(signal);
      const id = setTimeout(() => resolve(url), ms);
      signal.addEventListener("abort", () => {
        clearTimeout(id);
        reject(signal.reason);
      });
    }),
});

test("loadAll: concurrent ≈ the slowest item, sequential ≈ the sum; progress after every item", async () => {
  const progress = [];
  const t0 = performance.now();
  const r = await loadAll(manifest(5), {
    loaders: delayLoader(40),
    onProgress: (p) => progress.push(p.done),
  });
  const concurrent = performance.now() - t0;
  const t1 = performance.now();
  await loadAll(manifest(5), { loaders: delayLoader(40), sequential: true });
  const sequential = performance.now() - t1;
  assert.ok(concurrent < 120, `concurrent ${concurrent}`);
  assert.ok(sequential >= 195, `sequential ${sequential}`);
  assert.equal(r.assets.get("a3"), "/a3");
  assert.deepEqual([...new Set(progress)], [0, 1, 2, 3, 4, 5]);
});

test("loadAll: an optional failure degrades (null), a required failure rejects and cancels the rest", async () => {
  const loaders = {
    t: (url, { signal }) =>
      url === "/a1" ? Promise.reject(new HttpError(url, 404)) : delayLoader(60).t(url, { signal }),
  };
  const opt = manifest(3, false);
  const r = await loadAll(opt, { loaders, retry: { wait: noWait } });
  assert.equal(r.assets.get("a1"), null);
  assert.equal(r.items[1].status, "failed");
  assert.equal(r.items[0].status, "done");

  const seen = [];
  const req = manifest(3, true);
  const failing = {
    t: (url, o) =>
      url === "/a1" ? Promise.reject(new HttpError(url, 404)) : delayLoader(60, seen).t(url, o),
  };
  await assert.rejects(
    loadAll(req, { loaders: failing }),
    (e) => e instanceof LoadError && e.item.id === "a1",
  );
  assert.ok(
    seen.every((s) => s.aborted),
    "siblings were cancelled",
  );
});

test("loadAll: the caller's abort rejects with AbortError and marks items aborted", async () => {
  const c = new AbortController();
  let items;
  const p = loadAll(manifest(4), {
    loaders: delayLoader(200),
    signal: c.signal,
    onProgress: (pr) => {
      items = pr.items;
    },
  });
  setTimeout(() => c.abort(new DOMException("Esc", "AbortError")), 20);
  await assert.rejects(p, (e) => e.name === "AbortError");
  assert.ok(items.every((i) => i.status === "aborted"));
});
