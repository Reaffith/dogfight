import { torusDelta, wrapPosition } from "./arena.js";
import { ASTEROID, Asteroid } from "./asteroid.js";
import { Explosion } from "./explosion.js";
import { killShip } from "./players.js";
import { range } from "./random.js";
import { Vector2 } from "./vector.js";

/**
 * What a collision means. The collision system only reports overlapping pairs; these rules decide
 * what happens. Rules are data — { name, match, apply } — checked in order, each pair in both orders.
 * Note the pickup rule matches a *component* (`b.pickup`), not a class.
 */
export const RAM_DAMAGE = Object.freeze({ asteroid: 25, ship: 10 });

export const RULES = [
  { name: "pickup", match: (a, b) => a.kind === "ship" && b.pickup != null, apply: collectPickup },
  {
    name: "bullet hit",
    match: (a, b) => a.kind === "bullet" && (b.kind === "asteroid" || b.kind === "ship"),
    apply: bulletHit,
  },
  {
    name: "ship rams asteroid",
    match: (a, b) => a.kind === "ship" && b.kind === "asteroid",
    apply: shipAsteroid,
  },
  {
    name: "ship rams ship",
    match: (a, b) => a.kind === "ship" && b.kind === "ship",
    apply: shipShip,
  },
  {
    name: "asteroids bounce",
    match: (a, b) => a.kind === "asteroid" && b.kind === "asteroid",
    apply: (world, a, b) => bounce(world, a, b),
  },
];

/** Applies the first matching rule; returns its name (or null). Dead entities don't collide. */
export function resolveCollision(world, a, b) {
  if (!a.alive || !b.alive) return null;
  for (const rule of world.rules) {
    if (rule.match(a, b)) {
      rule.apply(world, a, b);
      return rule.name;
    }
    if (rule.match(b, a)) {
      rule.apply(world, b, a);
      return rule.name;
    }
  }
  return null;
}

function massOf(e) {
  return e.mass ?? e.radius * e.radius * 1.5;
}

/** Elastic-ish impulse along the contact normal, then push the circles apart. */
export function bounce(world, a, b, restitution = 0.8) {
  const delta = torusDelta(a.pos, b.pos, world);
  const dist = delta.length();
  const n = dist > 0 ? delta.scale(1 / dist) : new Vector2(1, 0);
  const ma = massOf(a);
  const mb = massOf(b);
  const vn = b.vel.sub(a.vel).dot(n);
  if (vn < 0) {
    const j = (-(1 + restitution) * vn) / (1 / ma + 1 / mb);
    a.vel = a.vel.sub(n.scale(j / ma));
    b.vel = b.vel.add(n.scale(j / mb));
  }
  const overlap = a.radius + b.radius - dist;
  if (overlap > 0) {
    a.pos = wrapPosition(a.pos.sub(n.scale((overlap * mb) / (ma + mb))), world);
    b.pos = wrapPosition(b.pos.add(n.scale((overlap * ma) / (ma + mb))), world);
  }
}

function collectPickup(world, ship, item) {
  ship.effects.set(item.pickup.effect, item.pickup.duration);
  item.destroy();
  world.emit("pickup", {
    player: ship.playerId,
    effect: item.pickup.effect,
    x: item.pos.x,
    y: item.pos.y,
  });
}

function bulletHit(world, bullet, target) {
  if (target.kind === "ship" && target.playerId === bullet.ownerId) return; // no friendly fire on yourself
  bullet.destroy();
  world.emit("hit", { target: target.kind, x: bullet.pos.x, y: bullet.pos.y });
  if (target.kind === "asteroid") {
    if (target.damage(bullet.damage)) breakAsteroid(world, target, bullet.ownerId);
  } else if (target.damage(bullet.damage)) {
    killShip(world, target, bullet.ownerId);
  }
}

function shipAsteroid(world, ship, asteroid) {
  bounce(world, ship, asteroid);
  if (ship.damage(RAM_DAMAGE.asteroid)) killShip(world, ship, null);
}

function shipShip(world, a, b) {
  bounce(world, a, b);
  const aDied = a.damage(RAM_DAMAGE.ship);
  const bDied = b.damage(RAM_DAMAGE.ship);
  if (aDied) killShip(world, a, b.playerId);
  if (bDied) killShip(world, b, a.playerId);
}

/** Score, a small explosion, and two smaller asteroids (they inherit components such as homing). */
export function breakAsteroid(world, asteroid, byPlayer) {
  const spec = ASTEROID[asteroid.size];
  const player = byPlayer != null ? world.players.get(byPlayer) : null;
  if (player) {
    player.score += spec.score;
    world.emit("score", {
      player: player.id,
      delta: spec.score,
      x: asteroid.pos.x,
      y: asteroid.pos.y,
    });
  }
  world.spawn(
    new Explosion({
      x: asteroid.pos.x,
      y: asteroid.pos.y,
      vx: asteroid.vel.x,
      vy: asteroid.vel.y,
      count: Math.round(asteroid.radius / 2),
      speed: 160,
      duration: 0.7,
      random: world.random,
      tint: "rock",
    }),
  );
  world.emit("exploded", {
    kind: "asteroid",
    size: asteroid.size,
    x: asteroid.pos.x,
    y: asteroid.pos.y,
  });
  if (!spec.splitInto) return;
  const child = ASTEROID[spec.splitInto];
  for (const side of [-1, 1]) {
    const dir =
      asteroid.vel.lengthSq() > 0 ? asteroid.vel.normalize() : Vector2.fromAngle(asteroid.angle);
    const vel = asteroid.vel.rotate(side * range(world.random, 0.35, 0.8)).scale(1.25);
    const offset = dir.rotate((side * Math.PI) / 2).scale(child.radius * 0.9);
    const pos = wrapPosition(asteroid.pos.add(offset), world);
    const piece = new Asteroid({
      x: pos.x,
      y: pos.y,
      vx: vel.x + range(world.random, -20, 20),
      vy: vel.y + range(world.random, -20, 20),
      size: spec.splitInto,
      spin: range(world.random, -1.5, 1.5),
      shape: Math.floor(world.random() * 1e6),
    });
    if (asteroid.homing) piece.homing = { ...asteroid.homing, targetId: null }; // components are data: copy
    world.spawn(piece);
  }
}
