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

/** State to draw: previous and current simulation states blended by alpha. */
export function interpolateShip(prev, curr, alpha, arena) {
  return {
    x: lerpWrapped(prev.x, curr.x, alpha, arena.width),
    y: lerpWrapped(prev.y, curr.y, alpha, arena.height),
    angle: lerpAngle(prev.angle, curr.angle, alpha),
    thrust: curr.thrust,
  };
}
