import { type ArenaSize, wrapDelta } from "./arena.ts";
import type { Vec2 } from "./vector.ts";
import type { AnyEntity, Broadphase } from "./world.ts";

/**
 * Collision detection as a separate, swappable system: it takes the collidable entities and the
 * arena, and returns the overlapping pairs. It knows nothing about what a collision means — that is
 * sim/rules.ts. Lab 7 can replace this function with a spatial hash without touching anything else.
 */

interface Circle {
  readonly pos: Vec2;
  readonly radius: number;
}

/** Circle–circle overlap on the torus (two ships on opposite edges can touch through the seam). */
export function circlesOverlap(a: Circle, b: Circle, arena: ArenaSize): boolean {
  const dx = wrapDelta(b.pos.x - a.pos.x, arena.width);
  const dy = wrapDelta(b.pos.y - a.pos.y, arena.height);
  const r = a.radius + b.radius;
  return dx * dx + dy * dy < r * r;
}

/** Naive broad phase: every pair, O(n²). Fine for tens of entities; Lab 7 measures where it stops being fine. */
export const findCollisionsNaive: Broadphase = (entities, arena) => {
  const pairs: Array<readonly [AnyEntity, AnyEntity]> = [];
  for (let i = 0; i < entities.length; i++) {
    const a = entities[i];
    if (!a) continue;
    for (let j = i + 1; j < entities.length; j++) {
      const b = entities[j];
      if (b && circlesOverlap(a, b, arena)) pairs.push([a, b]);
    }
  }
  return pairs;
};
