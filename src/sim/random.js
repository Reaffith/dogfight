/**
 * Seeded PRNG (mulberry32). The simulation never calls Math.random(): a world created with the same
 * seed and fed the same inputs produces the same game, which Lab 5 relies on.
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Uniform number in [min, max). */
export function range(random, min, max) {
  return min + random() * (max - min);
}
