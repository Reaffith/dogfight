/**
 * The arena has a fixed size in world units, independent of the window: resizing the browser or
 * playing on a phone must not change the physics (and in Lab 5 every client shares one world).
 * The renderer scales this rectangle to fit the canvas.
 */
export const ARENA = Object.freeze({ width: 1600, height: 900 });

/** Positive modulo: wrapCoord(-1, 100) === 99. */
export function wrapCoord(v, size) {
  return ((v % size) + size) % size;
}

/** Torus topology: leaving through one edge brings the ship back through the opposite edge. */
export function wrap(entity, arena = ARENA) {
  const x = wrapCoord(entity.x, arena.width);
  const y = wrapCoord(entity.y, arena.height);
  if (x === entity.x && y === entity.y) return entity;
  return { ...entity, x, y };
}
