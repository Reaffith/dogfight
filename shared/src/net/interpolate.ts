import type { Tick } from "../ids.ts";
import type { EntityState } from "../protocol/protocol.ts";
import type { ArenaSize } from "../sim/arena.ts";

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Interpolates a heading along the shortest arc. Plain lerp from 179° to -179° would spin the ship
 * 358° the long way round in one frame; the shortest difference is 2°.
 */
export function lerpAngle(a: number, b: number, t: number): number {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * t;
}

/**
 * Interpolates a coordinate on a wrapping axis. When the ship crosses the edge between two steps
 * (x: 1598 → 3), a plain lerp would draw it sweeping across the whole arena; here the jump is
 * recognised as a short move across the seam. The result may be slightly outside [0, size).
 */
export function lerpWrapped(a: number, b: number, t: number, size: number): number {
  let d = b - a;
  if (d > size / 2) d -= size;
  else if (d < -size / 2) d += size;
  return a + d * t;
}

/** The two snapshots around a tick and how far between them it is. */
export interface Bracket<S> {
  readonly a: S;
  readonly b: S;
  readonly t: number;
  /** Past the newest snapshot: the delay is too small for the network's jitter. */
  readonly starved: boolean;
}

/**
 * Remote entities are drawn in the past, between the two snapshots that bracket the render tick
 * (Lab 5, "entity interpolation"). The buffer keeps the last second of snapshots in tick order;
 * a late or duplicate snapshot is ignored.
 *
 * Generic over what it stores (Lab 6): anything with a tick. The client keeps decoded snapshots in
 * it; a test keeps `{ tick }` objects — and `bracket()` hands back the same type it was given.
 */
export class SnapshotBuffer<S extends { readonly tick: Tick }> {
  readonly capacity: number;
  readonly items: S[] = [];

  constructor(capacity = 40) {
    this.capacity = capacity;
  }

  get latest(): S | null {
    return this.items.at(-1) ?? null;
  }

  /** Returns false if the snapshot was older than the newest one (it is dropped). */
  push(snapshot: S): boolean {
    const latest = this.latest;
    if (latest && snapshot.tick <= latest.tick) return false;
    this.items.push(snapshot);
    if (this.items.length > this.capacity) this.items.shift();
    return true;
  }

  clear(): void {
    this.items.length = 0;
  }

  /**
   * The snapshots around `tick`: { a, b, t } with a.tick ≤ tick ≤ b.tick and t ∈ [0, 1].
   * Past the newest snapshot it holds the newest (`starved: true`); before the oldest it holds the
   * oldest.
   */
  bracket(tick: number): Bracket<S> | null {
    const items = this.items;
    const first = items[0];
    const last = items.at(-1);
    if (!first || !last) return null;
    if (tick >= last.tick) return { a: last, b: last, t: 0, starved: tick > last.tick };
    if (tick <= first.tick) return { a: first, b: first, t: 0, starved: false };
    let i = items.length - 2;
    while (i > 0 && (items[i]?.tick ?? 0) > tick) i -= 1;
    const a = items[i] ?? first;
    const b = items[i + 1] ?? last;
    return { a, b, t: (tick - a.tick) / (b.tick - a.tick), starved: false };
  }
}

/**
 * An entity between two snapshots: position along the shortest path on the torus, heading along the
 * shortest arc. If it exists only in `a` (it died in between) it stays at `a`; an entity that exists
 * only in `b` is not drawn yet (it did not exist at the render time).
 */
export function lerpEntity(
  ea: EntityState,
  eb: EntityState | undefined,
  t: number,
  arena: ArenaSize,
): EntityState {
  if (!eb) return { ...ea };
  return {
    ...ea,
    x: lerpWrapped(ea.x, eb.x, t, arena.width),
    y: lerpWrapped(ea.y, eb.y, t, arena.height),
    angle: lerpAngle(ea.angle, eb.angle, t),
  };
}
