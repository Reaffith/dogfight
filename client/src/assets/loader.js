/**
 * The asset pipeline: fetch → check → decode, with cancellation (AbortSignal), retries with
 * exponential backoff and jitter, and per-item progress over a concurrent Promise.all.
 */

/** A response arrived but its status says "no". fetch() itself does not reject on these. */
export class HttpError extends Error {
  constructor(url, status, statusText = "") {
    super(`HTTP ${status}${statusText ? ` ${statusText}` : ""} for ${url}`);
    this.name = "HttpError";
    this.url = url;
    this.status = status;
  }
}

/** A required asset failed; carries which one and why (`cause`). */
export class LoadError extends Error {
  constructor(item, cause) {
    super(`${item.url}: ${cause.message}`, { cause });
    this.name = "LoadError";
    this.item = item;
  }
}

/** 200 OK, but not what we asked for — e.g. an SPA host answering a missing file with index.html. */
export class ContentTypeError extends Error {
  constructor(url, expected, actual) {
    super(`${url}: expected ${expected}*, got ${actual || "no content-type"}`);
    this.name = "ContentTypeError";
    this.url = url;
  }
}

/**
 * fetch + the `ok` check every caller needs. Rejects on network errors, aborts and non-2xx, and —
 * when `expect` is given — on a response whose content-type doesn't start with it.
 */
export async function fetchOk(url, { signal, fetchImpl = globalThis.fetch, expect, init } = {}) {
  const res = await fetchImpl(url, { ...init, signal });
  if (!res.ok) {
    const error = new HttpError(url, res.status, res.statusText);
    // our API answers errors as { error: "..." }: keep the reason for the UI
    const body = await res.text().catch(() => "");
    try {
      error.detail = JSON.parse(body).error;
    } catch {
      error.detail = body.slice(0, 200);
    }
    throw error;
  }
  const type = res.headers?.get?.("content-type") ?? "";
  if (expect && type && !type.startsWith(expect)) throw new ContentTypeError(url, expect, type);
  return res;
}

/** The second step — reading the body — is separate: headers can be fine and the body broken. */
export async function fetchJson(url, options = {}) {
  const res = await fetchOk(url, options);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new SyntaxError(`${url}: invalid JSON (${err.message})`, { cause: err });
  }
}

/** Image via fetch (so we see the HTTP status) and createImageBitmap (decodes off the main thread). */
export async function loadImage(url, { signal, fetchImpl } = {}) {
  const res = await fetchOk(url, { signal, fetchImpl, expect: "image/" });
  const blob = await res.blob();
  signal?.throwIfAborted();
  return createImageBitmap(blob);
}

/** Decoded during loading, so the first shot plays with zero latency. */
export async function loadAudio(ctx, url, { signal, fetchImpl } = {}) {
  const res = await fetchOk(url, { signal, fetchImpl, expect: "audio/" });
  const bytes = await res.arrayBuffer();
  signal?.throwIfAborted();
  return ctx.decodeAudioData(bytes);
}

export const loadJson = (url, options) => fetchJson(url, options);

/** POST a JSON body, get JSON back (the lobby's "create room"). */
export function postJson(url, body, options = {}) {
  return fetchJson(url, {
    ...options,
    init: {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  });
}

/**
 * Worth trying again? Network failures (fetch rejects with TypeError), a per-attempt timeout, 5xx,
 * 408 and 429 — yes. 4xx, bad JSON, undecodable data and a user's abort — no: the same request
 * would fail the same way.
 */
export function isRetriable(err) {
  if (!err) return false;
  if (err.name === "TimeoutError") return true;
  if (err.name === "AbortError") return false;
  if (err instanceof HttpError)
    return err.status >= 500 || err.status === 408 || err.status === 429;
  return err instanceof TypeError;
}

/** setTimeout as a promise that an AbortSignal can cut short. */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(id);
      reject(signal.reason);
    };
    const id = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Calls `fn({ attempt, signal })` until it succeeds, the error is not retriable, attempts run out or
 * `signal` aborts. Each attempt gets its own timeout (`timeoutMs`). Waits between attempts use
 * "full jitter": a random delay in [0, min(maxMs, baseMs · 2^(attempt-1))), so many clients that
 * failed together don't retry together.
 */
export async function withRetry(
  fn,
  {
    attempts = 3,
    baseMs = 250,
    maxMs = 3000,
    timeoutMs = 0,
    signal,
    random = Math.random,
    wait = sleep,
    onRetry,
  } = {},
) {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    const signals = [signal, timeoutMs ? AbortSignal.timeout(timeoutMs) : null].filter(Boolean);
    const attemptSignal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    try {
      return await fn({ attempt, signal: attemptSignal });
    } catch (err) {
      if (signal?.aborted) throw signal.reason; // the caller cancelled: stop, don't retry
      if (attempt >= attempts || !isRetriable(err)) throw err;
      const delay = Math.round(random() * Math.min(maxMs, baseMs * 2 ** (attempt - 1)));
      onRetry?.({ attempt, delay, error: err });
      await wait(delay, signal);
    }
  }
}

/**
 * Loads every item of the manifest concurrently (or one after another with `sequential`, for the
 * timing comparison). Progress is reported per item as each one settles — Promise.all alone says
 * nothing until the very end.
 *
 * Required items: the first failure rejects loadAll with a LoadError and aborts the remaining
 * downloads (Promise.all doesn't cancel anything by itself). Optional items: a failure is recorded
 * and the value is null — the game degrades (no sound, vector sprites) instead of not starting.
 *
 * @param {{assets: {id:string,type:string,url:string,required:boolean}[]}} manifest
 * @param {{ loaders: Record<string, (url, {signal}) => Promise<any>> }} options
 */
export async function loadAll(
  manifest,
  {
    baseUrl = "",
    loaders,
    signal,
    onProgress,
    onRetry,
    retry = {},
    sequential = false,
    now = () => performance.now(),
  },
) {
  const inner = new AbortController();
  const stop = () => inner.abort(signal.reason);
  signal?.addEventListener("abort", stop, { once: true });
  const items = manifest.assets.map((a) => ({
    ...a,
    status: "pending",
    ms: 0,
    attempts: 0,
    error: null,
  }));
  let done = 0;
  const report = () => onProgress?.({ done, total: items.length, items });
  const started = now();

  async function loadOne(item) {
    const t0 = now();
    item.status = "loading";
    report();
    try {
      const value = await withRetry(
        ({ attempt, signal: s }) => {
          item.attempts = attempt;
          return loaders[item.type](baseUrl + item.url, { signal: s });
        },
        {
          ...retry,
          signal: inner.signal,
          onRetry: (info) => {
            item.status = "retrying";
            item.lastError = info.error.message;
            onRetry?.(item, info);
            report();
          },
        },
      );
      item.status = "done";
      return value;
    } catch (err) {
      item.error = err;
      item.status = inner.signal.aborted ? "aborted" : "failed";
      if (inner.signal.aborted) throw inner.signal.reason; // cancelled by the caller or by a failed sibling
      if (item.required) {
        const failure = new LoadError(item, err);
        inner.abort(failure); // fail fast: cancel the remaining downloads
        throw failure;
      }
      return null;
    } finally {
      item.ms = now() - t0;
      done += 1;
      report();
    }
  }

  try {
    let values;
    if (sequential) {
      values = [];
      for (const item of items) values.push(await loadOne(item));
    } else {
      values = await Promise.all(items.map(loadOne));
    }
    return {
      assets: new Map(items.map((it, i) => [it.id, values[i]])),
      items,
      ms: now() - started,
    };
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}
