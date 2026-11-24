/**
 * Sound effects through Web Audio. The AudioContext is created at start-up (decoding works while it
 * is suspended) and resumed by the first user gesture — browsers don't let a page make sound before
 * the player has clicked or pressed a key. Buffers are decoded during the loading screen, so playing
 * one is just "new AudioBufferSourceNode → start()": zero latency, and many can overlap.
 *
 * The simulation never imports this module: attachSound() subscribes to the world's events.
 */
export function createSoundSystem() {
  const AC = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  const ctx = AC ? new AC() : null;
  const master = ctx?.createGain();
  if (ctx) {
    master.gain.value = 0.6;
    master.connect(ctx.destination);
  }
  let buffers = new Map();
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
      if (!ctx || !buffer || ctx.state !== "running") return false;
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

/**
 * Plays sounds for world events, panned by the event's x position. `signal` removes every listener
 * at once when the match ends (addEventListener accepts an AbortSignal).
 */
export function attachSound(world, sound, { signal, me = "p1" } = {}) {
  const pan = (x) => (x / world.width) * 2 - 1;
  const on = (type, fn) => world.addEventListener(type, (e) => fn(e.detail), { signal });
  on("fired", (d) =>
    sound.play("fire", {
      pan: pan(d.x),
      volume: d.playerId === me ? 0.7 : 0.35,
      rate: d.homing ? 0.8 : 1,
    }),
  );
  on("hit", (d) => sound.play("hit", { pan: pan(d.x), volume: 0.6 }));
  on("exploded", (d) =>
    sound.play("explosion", {
      pan: pan(d.x),
      volume: d.kind === "ship" ? 1 : 0.45,
      rate: d.kind === "ship" ? 1 : { large: 1.1, medium: 1.35, small: 1.6 }[d.size],
    }),
  );
  on("pickup", (d) => sound.play("pickup", { pan: pan(d.x), volume: 0.8 }));
}
