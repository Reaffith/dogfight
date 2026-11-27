import type { World } from "../sim/world.ts";

/**
 * FNV-1a over a string: a cheap fingerprint of a world state. Two runs of the same match (two
 * processes, two runtimes) agree on the hash if and only if they agree on every number in the state.
 */
export function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * Every number that matters, at full precision (JSON keeps a float64 exactly as its shortest
 * round-trip decimal), entities in the world's iteration order.
 */
export function worldHash(world: World): string {
  const parts: Array<string | number | null> = [world.tick, world.time];
  for (const e of world) {
    if (!e.alive) continue;
    parts.push(e.id, e.kind, e.pos.x, e.pos.y, e.vel.x, e.vel.y, e.angle);
    if (e.kind === "ship") parts.push(e.hp, e.cooldown, e.invulnerable);
  }
  for (const p of world.players.values()) parts.push(p.id, p.score, p.kills, p.deaths, p.shipId);
  return fnv1a(JSON.stringify(parts));
}
