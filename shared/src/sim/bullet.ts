import { asSeq, type PlayerId, type Seq } from "../ids.ts";
import { Entity } from "./entity.ts";

export interface BulletOptions {
  x: number;
  y: number;
  vx: number;
  vy: number;
  ownerId?: PlayerId | null;
  ttl?: number;
  damage?: number;
  seq?: Seq;
}

/**
 * Bullets are pooled (Lab 7): a bullet lives ~1.1 s — long enough to survive two scavenges and be
 * promoted to the old generation, so every shot used to add to the next major GC. A pooled bullet is
 * promoted once and reused. The world releases a bullet when its sweep removes it; nothing else may
 * keep a reference to a dead bullet (the snapshot, the events and the renderer copy what they need).
 */
const pool: Bullet[] = [];
const POOL_MAX = 1024;

/** How many bullets wait in the pool (for tests and the profiler). */
export function pooledBullets(): number {
  return pool.length;
}

/** A shot. Flies straight (unless it carries a homing component) and dies after `ttl` seconds. */
export class Bullet extends Entity {
  readonly kind = "bullet";
  /** Player id: a bullet never hits its owner's ship. */
  ownerId: PlayerId | null;
  /** The owner's input seq that fired it (Lab 5: matches a predicted bullet). */
  seq: Seq;
  ttl: number;
  damage: number;

  constructor({
    x,
    y,
    vx,
    vy,
    ownerId = null,
    ttl = 1,
    damage = 20,
    seq = asSeq(0),
  }: BulletOptions) {
    super({ x, y, vx, vy, angle: Math.atan2(vy, vx), radius: 3 });
    this.ownerId = ownerId;
    this.seq = seq;
    this.ttl = ttl;
    this.damage = damage;
  }

  /** A bullet from the pool, set up exactly as `new Bullet(options)` would be. */
  static take(options: BulletOptions): Bullet {
    const bullet = pool.pop();
    if (!bullet) return new Bullet(options);
    const { x, y, vx, vy, ownerId = null, ttl = 1, damage = 20, seq = asSeq(0) } = options;
    bullet.reinit({ x, y, vx, vy, angle: Math.atan2(vy, vx), radius: 3 });
    bullet.ownerId = ownerId;
    bullet.seq = seq;
    bullet.ttl = ttl;
    bullet.damage = damage;
    return bullet;
  }

  /** Back to the pool (World's sweep calls it for a bullet it has just removed). */
  static release(bullet: Bullet): void {
    bullet.world = null; // a pooled bullet must not keep its old world alive
    bullet.homing = null;
    if (pool.length < POOL_MAX) pool.push(bullet);
  }

  override update(dt: number): void {
    super.update(dt);
    this.angle = this.vel.angle();
    this.ttl -= dt;
    if (this.ttl <= 0) this.destroy();
  }
}
