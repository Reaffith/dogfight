import { ARENA_IDS, type ArenaDef } from "@dogfight/shared/sim/arenas.ts";
import { z } from "zod";
import {
  type FetchImpl,
  type LoadItem,
  type LoadResult,
  loadAll,
  loadAudio,
  loadImage,
  loadJson,
  type Manifest,
  type Progress,
  type RetryInfo,
  withRetry,
} from "./loader.ts";

export const ASSET_BASE = "/assets/";

/**
 * Lab 6: the asset files are data from the network like any other, so each JSON kind has a schema
 * — the manifest, a sprite atlas, an arena. A malformed file is a load error with a precise
 * message instead of an `undefined` three modules later.
 */
const ManifestSchema = z.object({
  assets: z.array(
    z.object({
      id: z.string().min(1),
      type: z.enum(["image", "json", "audio"]),
      url: z.string().min(1),
      required: z.boolean(),
    }),
  ),
});

const Frame = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
const AtlasSchema = z.object({ scale: z.number().positive(), frames: z.record(z.string(), Frame) });

const ArenaSchema = z.object({
  id: z.enum(ARENA_IDS),
  name: z.string(),
  width: z.number().positive(),
  height: z.number().positive(),
  asteroids: z.number().int().min(0),
  hunters: z.number().int().min(0),
  rockBudget: z.number().min(0),
  pickupEvery: z.number().positive(),
  maxPickups: z.number().int().min(0),
});

export interface SpriteFrame {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
export interface SpriteSheet {
  readonly image: CanvasImageSource;
  readonly frames: Readonly<Record<string, SpriteFrame>>;
  /** Pixels of the sheet per world unit. */
  readonly scale: number;
}
export interface Sprites {
  readonly ships: SpriteSheet | null;
  readonly rocks: SpriteSheet | null;
  readonly fx: SpriteSheet | null;
}

/** What the rest of the game sees after loading: sprite sheets, decoded sounds, arena configs. */
export interface AssetStore {
  readonly sprites: Sprites;
  readonly sounds: ReadonlyMap<string, AudioBuffer>;
  readonly arenas: ReadonlyMap<string, ArenaDef>;
  readonly missing: readonly LoadItem[];
}

const isImage = (v: unknown): v is CanvasImageSource =>
  typeof ImageBitmap !== "undefined" && v instanceof ImageBitmap;
const isAudio = (v: unknown): v is AudioBuffer =>
  typeof AudioBuffer !== "undefined" && v instanceof AudioBuffer;

export function buildAssetStore(result: LoadResult): AssetStore {
  const get = (id: string): unknown => result.assets.get(id) ?? null;
  const sheet = (name: string): SpriteSheet | null => {
    const image = get(`${name}.img`);
    const atlas = AtlasSchema.safeParse(get(`${name}.atlas`));
    return isImage(image) && atlas.success
      ? { image, frames: atlas.data.frames, scale: atlas.data.scale }
      : null;
  };
  const sounds = new Map<string, AudioBuffer>();
  const arenas = new Map<string, ArenaDef>();
  for (const item of result.items) {
    const value = get(item.id);
    if (!value) continue;
    if (item.type === "audio" && isAudio(value)) sounds.set(item.id.replace(/^sfx\./, ""), value);
    if (item.id.startsWith("arena.")) {
      const arena = ArenaSchema.safeParse(value);
      if (arena.success) arenas.set(arena.data.id, arena.data);
    }
  }
  return {
    sprites: { ships: sheet("ships"), rocks: sheet("rocks"), fx: sheet("fx") },
    sounds,
    arenas,
    missing: result.items.filter((it) => it.status !== "done"),
  };
}

/** The manifest: parsed, or a SyntaxError that says what is wrong with it. */
export function parseManifest(value: unknown): Manifest {
  const parsed = ManifestSchema.safeParse(value);
  if (!parsed.success)
    throw new SyntaxError(`manifest.json: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

/** A required arena file must also be a valid arena: checked while loading, so it can fail loading. */
async function loadArena(url: string, options: Parameters<typeof loadJson>[1]): Promise<unknown> {
  const value = await loadJson(url, options);
  if (!url.includes("/arenas/")) return value;
  const parsed = ArenaSchema.safeParse(value);
  if (!parsed.success)
    throw new SyntaxError(`${url}: not an arena (${parsed.error.issues[0]?.message})`);
  return parsed.data;
}

/** manifest.json first (everything else depends on it), then all assets concurrently. */
export async function loadGameAssets({
  audioContext,
  signal,
  onProgress,
  onRetry,
  transformUrl = (u) => u,
  sequential,
}: {
  audioContext: BaseAudioContext | null;
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
  onRetry?: (item: LoadItem, info: RetryInfo) => void;
  transformUrl?: (url: string) => string;
  sequential?: boolean;
}): Promise<LoadResult & { store: AssetStore }> {
  const fetchImpl: FetchImpl = (url, init) => fetch(transformUrl(url), init);
  const retry = { attempts: 3, baseMs: 300, maxMs: 2000, timeoutMs: 2500 };
  const manifest = parseManifest(
    await withRetry(
      ({ signal: s }) => loadJson(`${ASSET_BASE}manifest.json`, { signal: s, fetchImpl }),
      { ...retry, signal },
    ),
  );
  const result = await loadAll(manifest, {
    baseUrl: ASSET_BASE,
    loaders: {
      image: (url, o) => loadImage(url, { ...o, fetchImpl }),
      json: (url, o) => loadArena(url, { ...o, fetchImpl }),
      audio: (url, o) => {
        if (!audioContext) return Promise.reject(new Error("Web Audio is not available"));
        return loadAudio(audioContext, url, { ...o, fetchImpl });
      },
    },
    signal,
    onProgress,
    onRetry,
    sequential,
    retry,
  });
  return { ...result, store: buildAssetStore(result) };
}
