import { type Vec2, Vector2 } from "./vector.ts";

/** What the wrapping functions need to know about an arena: its size. A World, an ArenaDef and a NetGame all fit. */
export interface ArenaSize {
  readonly width: number;
  readonly height: number;
}

/**
 * The arena has a fixed size in world units, independent of the window: resizing the browser or
 * playing on a phone must not change the physics (and in Lab 5 every client shares one world).
 * The renderer scales this rectangle to fit the canvas. Topologically it is a torus.
 */
export const ARENA: ArenaSize = Object.freeze({ width: 1600, height: 900 });

/** Positive modulo: wrapCoord(-1, 100) === 99. */
export function wrapCoord(v: number, size: number): number {
  return ((v % size) + size) % size;
}

/** Leaving through one edge brings you back through the opposite edge. */
export function wrapPosition(pos: Vector2, arena: ArenaSize = ARENA): Vector2 {
  const x = wrapCoord(pos.x, arena.width);
  const y = wrapCoord(pos.y, arena.height);
  return x === pos.x && y === pos.y ? pos : new Vector2(x, y);
}

/** Shortest difference along one wrapping axis, in (-size/2, size/2]. */
export function wrapDelta(d: number, size: number): number {
  if (d > size / 2) return d - size;
  if (d <= -size / 2) return d + size;
  return d;
}

/** Shortest vector from `a` to `b` on the torus (through an edge if that is shorter). */
export function torusDelta(a: Vec2, b: Vec2, arena: ArenaSize = ARENA): Vector2 {
  return new Vector2(wrapDelta(b.x - a.x, arena.width), wrapDelta(b.y - a.y, arena.height));
}
