import { loadAll, loadAudio, loadImage, loadJson, withRetry } from "./loader.js";

export const ASSET_BASE = "/assets/";

/** What the rest of the game sees after loading: sprite sheets, decoded sounds, arena configs. */
export function buildAssetStore(result) {
  const get = (id) => result.assets.get(id) ?? null;
  const sheet = (name) => {
    const image = get(`${name}.img`);
    const atlas = get(`${name}.atlas`);
    return image && atlas ? { image, frames: atlas.frames, scale: atlas.scale } : null;
  };
  const sounds = new Map();
  const arenas = new Map();
  for (const item of result.items) {
    const value = get(item.id);
    if (!value) continue;
    if (item.type === "audio") sounds.set(item.id.replace(/^sfx\./, ""), value);
    if (item.id.startsWith("arena.")) arenas.set(value.id, value);
  }
  return {
    sprites: { ships: sheet("ships"), rocks: sheet("rocks"), fx: sheet("fx") },
    sounds,
    arenas,
    missing: result.items.filter((it) => it.status !== "done"),
  };
}

/** manifest.json first (everything else depends on it), then all assets concurrently. */
export async function loadGameAssets({
  audioContext,
  signal,
  onProgress,
  onRetry,
  transformUrl = (u) => u,
  sequential,
}) {
  const fetchImpl = (url, init) => fetch(transformUrl(url), init);
  const retry = { attempts: 3, baseMs: 300, maxMs: 2000, timeoutMs: 2500 };
  const manifest = await withRetry(
    ({ signal: s }) => loadJson(`${ASSET_BASE}manifest.json`, { signal: s, fetchImpl }),
    { ...retry, signal },
  );
  const loaders = {
    image: (url, o) => loadImage(url, { ...o, fetchImpl }),
    json: (url, o) => loadJson(url, { ...o, fetchImpl }),
    audio: (url, o) => loadAudio(audioContext, url, { ...o, fetchImpl }),
  };
  const result = await loadAll(manifest, {
    baseUrl: ASSET_BASE,
    loaders,
    signal,
    onProgress,
    onRetry,
    sequential,
    retry,
  });
  return { ...result, store: buildAssetStore(result) };
}
