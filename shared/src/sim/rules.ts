import type { PlayerId } from "../ids.ts";
import { torusDelta, wrapPosition } from "./arena.ts";
import { ASTEROID, Asteroid } from "./asteroid.ts";
import { Explosion } from "./explosion.ts";
import type { PickupComponent } from "./pickup.ts";
import { killShip } from "./players.ts";
import { range } from "./random.ts";
import type { Ship } from "./ship.ts";
import { Vector2 } from "./vector.ts";
import type { AnyEntity, World } from "./world.ts";

/**
 * What a collision means. The collision system only reports overlapping pairs; these rules decide
 * what happens. Rules are data — checked in order, each pair in both orders.
 * Note the pickup rule matches a *component* (`b.pickup`), not a class.
 *
 * Lab 6: a rule is built from two type guards and an `apply` that receives the narrowed types, so
 * `bulletHit` gets (Bullet, Ship | Asteroid) and can't be called with anything else. `rule()` hides
 * the two type parameters behind `tryApply`, so rules of different shapes live in one array.
 */
export const RAM_DAMAGE: Readonly<{ asteroid: number; ship: number }> = Object.freeze({
  asteroid: 25,
  ship: 10,
});

export interface CollisionRule {
  readonly name: string;
  /** Applies the rule if (a, b) — in this order — matches it; returns whether it did. */
  tryApply(world: World, a: AnyEntity, b: AnyEntity): boolean;
}

type Guard<T extends AnyEntity> = (e: AnyEntity) => e is T;

export function rule<A extends AnyEntity, B extends AnyEntity>(
  name: string,
  isA: Guard<A>,
  isB: Guard<B>,
  apply: (world: World, a: A, b: B) => void,
): CollisionRule {
  return {
    name,
    tryApply(world, a, b) {
      if (!isA(a) || !isB(b)) return false;
      apply(world, a, b);
      return true;
    },
  };
}

type Target = Extract<AnyEntity, { kind: "ship" | "asteroid" }>;
type WithPickup = AnyEntity & { pickup: PickupComponent };

const isShip = (e: AnyEntity): e is Ship => e.kind === "ship";
const isBullet = (e: AnyEntity): e is Extract<AnyEntity, { kind: "bullet" }> => e.kind === "bullet";
const isAsteroid = (e: AnyEntity): e is Asteroid => e.kind === "asteroid";
const isTarget = (e: AnyEntity): e is Target => e.kind === "asteroid" || e.kind === "ship";
const hasPickup = (e: AnyEntity): e is WithPickup => e.pickup != null;

export const RULES: readonly CollisionRule[] = Object.freeze([
  rule("pickup", isShip, hasPickup, collectPickup),
  rule("bullet hit", isBullet, isTarget, bulletHit),
  rule("ship rams asteroid", isShip, isAsteroid, shipAsteroid),
  rule("ship rams ship", isShip, isShip, shipShip),
  rule("asteroids bounce", isAsteroid, isAsteroid, (world, a, b) => bounce(world, a, b)),
]);

/** Applies the first matching rule; returns its name (or null). Dead entities don't collide. */
export function resolveCollision(world: World, a: AnyEntity, b: AnyEntity): string | null {
  if (!a.alive || !b.alive) return null;
  for (const r of world.rules) {
    if (r.tryApply(world, a, b) || r.tryApply(world, b, a)) return r.name;
  }
  return null;
}

function massOf(e: AnyEntity): number {
  return e.kind === "asteroid" ? e.mass : e.radius * e.radius * 1.5;
}

/** Elastic-ish impulse along the contact normal, then push the circles apart. */
export function bounce(world: World, a: AnyEntity, b: AnyEntity, restitution = 0.8): void {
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

function collectPickup(world: World, ship: Ship, item: WithPickup): void {
  ship.effects.set(item.pickup.effect, item.pickup.duration);
  item.destroy();
  world.record({
    type: "pickup",
    player: ship.playerId,
    effect: item.pickup.effect,
    x: item.pos.x,
    y: item.pos.y,
  });
}

function bulletHit(world: World, bullet: Extract<AnyEntity, { kind: "bullet" }>, target: Target) {
  if (target.kind === "ship" && target.playerId === bullet.ownerId) return; // no friendly fire on yourself
  bullet.destroy();
  world.record({ type: "hit", target: target.kind, x: bullet.pos.x, y: bullet.pos.y });
  if (target.kind === "asteroid") {
    if (target.damage(bullet.damage)) breakAsteroid(world, target, bullet.ownerId);
  } else if (target.damage(bullet.damage)) {
    killShip(world, target, bullet.ownerId);
  }
}

function shipAsteroid(world: World, ship: Ship, asteroid: Asteroid): void {
  bounce(world, ship, asteroid);
  if (ship.damage(RAM_DAMAGE.asteroid)) killShip(world, ship, null);
}

function shipShip(world: World, a: Ship, b: Ship): void {
  bounce(world, a, b);
  const aDied = a.damage(RAM_DAMAGE.ship);
  const bDied = b.damage(RAM_DAMAGE.ship);
  if (aDied) killShip(world, a, b.playerId);
  if (bDied) killShip(world, b, a.playerId);
}

/** Score, a small explosion, and two smaller asteroids (they inherit components such as homing). */
export function breakAsteroid(world: World, asteroid: Asteroid, byPlayer: PlayerId | null): void {
  const spec = ASTEROID[asteroid.size];
  const player = byPlayer != null ? world.players.get(byPlayer) : undefined;
  if (player) {
    player.score += spec.score;
    world.record({
      type: "score",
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
  world.record({
    type: "exploded",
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
