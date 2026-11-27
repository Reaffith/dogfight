export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Interpolates a heading along the shortest arc. Plain lerp from 179° to -179° would spin the ship
 * 358° the long way round in one frame; the shortest difference is 2°.
 */
export function lerpAngle(a, b, t) {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * t;
}

/**
 * Interpolates a coordinate on a wrapping axis. When the ship crosses the edge between two steps
 * (x: 1598 → 3), a plain lerp would draw it sweeping across the whole arena; here the jump is
 * recognised as a short move across the seam. The result may be slightly outside [0, size).
 */
export function lerpWrapped(a, b, t, size) {
  let d = b - a;
  if (d > size / 2) d -= size;
  else if (d < -size / 2) d += size;
  return a + d * t;
}

/**
 * Remote entities are drawn in the past, between the two snapshots that bracket the render tick
 * (Lab 5, "entity interpolation"). The buffer keeps the last second of snapshots in tick order;
 * a late or duplicate snapshot is ignored.
 */
export class SnapshotBuffer {
  constructor(capacity = 40) {
    this.capacity = capacity;
    this.items = [];
  }

  get latest() {
    return this.items.at(-1) ?? null;
  }

  /** Returns false if the snapshot was older than the newest one (it is dropped). */
  push(snapshot) {
    const latest = this.latest;
    if (latest && snapshot.tick <= latest.tick) return false;
    this.items.push(snapshot);
    if (this.items.length > this.capacity) this.items.shift();
    return true;
  }

  clear() {
    this.items.length = 0;
  }

  /**
   * The snapshots around `tick`: { a, b, t } with a.tick ≤ tick ≤ b.tick and t ∈ [0, 1].
   * Past the newest snapshot it holds the newest (`starved: true`: the delay is too small for the
   * network's jitter); before the oldest it holds the oldest.
   */
  bracket(tick) {
    const items = this.items;
    if (!items.length) return null;
    const last = items.at(-1);
    if (tick >= last.tick) return { a: last, b: last, t: 0, starved: tick > last.tick };
    if (tick <= items[0].tick) return { a: items[0], b: items[0], t: 0, starved: false };
    let i = items.length - 2;
    while (i > 0 && items[i].tick > tick) i -= 1;
    const a = items[i];
    const b = items[i + 1];
    return { a, b, t: (tick - a.tick) / (b.tick - a.tick), starved: false };
  }
}

/**
 * An entity between two snapshots: position along the shortest path on the torus, heading along the
 * shortest arc. If it exists only in `a` (it died in between) it stays at `a`; an entity that exists
 * only in `b` is not drawn yet (it did not exist at the render time).
 */
export function lerpEntity(ea, eb, t, arena) {
  if (!eb) return { ...ea };
  return {
    ...ea,
    x: lerpWrapped(ea.x, eb.x, t, arena.width),
    y: lerpWrapped(ea.y, eb.y, t, arena.height),
    angle: lerpAngle(ea.angle, eb.angle, t),
  };
}
