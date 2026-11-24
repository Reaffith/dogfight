import { wrapDelta } from "./arena.js";

/**
 * Collision detection as a separate, swappable system: it takes the collidable entities and the
 * arena, and returns the overlapping pairs. It knows nothing about what a collision means — that is
 * sim/rules.js. Lab 7 can replace this function with a spatial hash without touching anything else.
 */

/** Circle–circle overlap on the torus (two ships on opposite edges can touch through the seam). */
export function circlesOverlap(a, b, arena) {
  const dx = wrapDelta(b.pos.x - a.pos.x, arena.width);
  const dy = wrapDelta(b.pos.y - a.pos.y, arena.height);
  const r = a.radius + b.radius;
  return dx * dx + dy * dy < r * r;
}

/** Naive broad phase: every pair, O(n²). Fine for tens of entities; Lab 7 measures where it stops being fine. */
export function findCollisionsNaive(entities, arena) {
  const pairs = [];
  for (let i = 0; i < entities.length; i++) {
    const a = entities[i];
    for (let j = i + 1; j < entities.length; j++) {
      const b = entities[j];
      if (circlesOverlap(a, b, arena)) pairs.push([a, b]);
    }
  }
  return pairs;
}
