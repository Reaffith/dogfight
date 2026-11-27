import type { AsteroidSize } from "@dogfight/shared/sim/asteroid.ts";
import type { WorldView } from "../view.ts";

export interface PlayOptions {
  readonly pan?: number;
  readonly volume?: number;
  readonly rate?: number;
}

export interface SoundSystem {
  readonly ctx: AudioContext | null;
  readonly state: AudioContextState | "unavailable";
  readonly muted: boolean;
  setBuffers(map: ReadonlyMap<string, AudioBuffer>): void;
  unlock(): Promise<void>;
  toggleMute(): boolean;
  play(name: string, options?: PlayOptions): boolean;
}

/**
 * Sound effects through Web Audio. The AudioContext is created at start-up (decoding works while it
 * is suspended) and resumed by the first user gesture — browsers don't let a page make sound before
 * the player has clicked or pressed a key. Buffers are decoded during the loading screen, so playing
 * one is just "new AudioBufferSourceNode → start()": zero latency, and many can overlap.
 *
 * The simulation never imports this module: attachSound() subscribes to the world's events.
 */
export function createSoundSystem(): SoundSystem {
  const ctx = typeof AudioContext === "function" ? new AudioContext() : null;
  // Lab 6: `master` was `ctx?.createGain()` — `GainNode | undefined` — and then used unchecked
  const master = ctx ? ctx.createGain() : null;
  if (ctx && master) {
    master.gain.value = 0.6;
    master.connect(ctx.destination);
  }
  let buffers: ReadonlyMap<string, AudioBuffer> = new Map();
  let muted = false;

  return {
    ctx,
    get state() {
      return ctx?.state ?? "unavailable";
    },
    get muted() {
      return muted;
    },
    setBuffers(map) {
      buffers = map;
    },
    /** Call from a user gesture (click, key press). Safe to call many times. */
    async unlock() {
      if (ctx?.state === "suspended") await ctx.resume();
    },
    toggleMute() {
      muted = !muted;
      if (master) master.gain.value = muted ? 0 : 0.6;
      return muted;
    },
    play(name, { pan = 0, volume = 1, rate = 1 } = {}) {
      const buffer = buffers.get(name);
      if (!ctx || !master || !buffer || ctx.state !== "running") return false;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      const gain = ctx.createGain();
      gain.gain.value = volume;
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      source.connect(gain).connect(panner).connect(master);
      source.start();
      return true;
    },
  };
}

const ROCK_RATE: Readonly<Record<AsteroidSize, number>> = { large: 1.1, medium: 1.35, small: 1.6 };

/**
 * Plays sounds for world events, panned by the event's x position. `signal` removes every listener
 * at once when the match ends. Generic over how the world names players (see ui/hud.ts).
 */
export function attachSound<P>(
  world: WorldView<P>,
  sound: Pick<SoundSystem, "play">,
  { signal, isMe }: { signal?: AbortSignal; isMe: (player: P | null) => boolean },
): void {
  const pan = (x: number) => (x / world.width) * 2 - 1;
  const opts = { signal };
  world.on(
    "fired",
    (d) =>
      sound.play("fire", {
        pan: pan(d.x),
        volume: isMe(d.playerId) ? 0.7 : 0.35,
        rate: d.homing ? 0.8 : 1,
      }),
    opts,
  );
  world.on("hit", (d) => sound.play("hit", { pan: pan(d.x), volume: 0.6 }), opts);
  world.on(
    "exploded",
    (d) =>
      sound.play("explosion", {
        pan: pan(d.x),
        volume: d.kind === "ship" ? 1 : 0.45,
        rate: d.kind === "ship" ? 1 : ROCK_RATE[d.size],
      }),
    opts,
  );
  world.on("pickup", (d) => sound.play("pickup", { pan: pan(d.x), volume: 0.8 }), opts);
}
