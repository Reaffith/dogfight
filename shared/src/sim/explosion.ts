import { Entity } from "./entity.ts";
import { type Random, range } from "./random.ts";

/** One spark of an explosion. Mutable on purpose: updated in place every step. */
export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
}

export type ExplosionTint = "ship" | "rock";

export interface ExplosionOptions {
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  count?: number;
  speed?: number;
  duration?: number;
  random: Random;
  tint?: ExplosionTint;
}

/**
 * Particles are pooled (Lab 7, Nystrom's Object Pool): a dead explosion hands its particles back,
 * the next one takes them. A particle lives up to a second — long enough to survive two young-
 * generation collections and be promoted, which is what fills the old generation and brings on the
 * major GCs. A pooled particle is promoted once and then lives forever, at a known count.
 */
const pool: Particle[] = [];
const POOL_MAX = 4096;

/** How many particles wait in the pool (for tests and the profiler). */
export function pooledParticles(): number {
  return pool.length;
}

/**
 * A burst of particles. One Explosion entity owns many short-lived particle objects (plain
 * { x, y, vx, vy, life }), taken from a shared pool and returned when it dies. Not collidable.
 */
export class Explosion extends Entity {
  readonly kind = "explosion";
  tint: ExplosionTint;
  duration: number;
  age = 0;
  particles: Particle[];

  constructor({
    x,
    y,
    vx = 0,
    vy = 0,
    count = 40,
    speed = 260,
    duration = 1,
    random,
    tint = "ship",
  }: ExplosionOptions) {
    super({ x, y, vx, vy });
    this.collides = false;
    this.tint = tint;
    this.duration = duration;
    this.particles = [];
    for (let i = 0; i < count; i++) {
      // the same three random draws, in the same order, as before the pool: same explosions
      const angle = range(random, 0, Math.PI * 2);
      const s = range(random, speed * 0.2, speed);
      const p = pool.pop() ?? { x: 0, y: 0, vx: 0, vy: 0, life: 0 };
      p.x = x;
      p.y = y;
      p.vx = vx * 0.4 + Math.cos(angle) * s;
      p.vy = vy * 0.4 + Math.sin(angle) * s;
      p.life = range(random, duration * 0.4, duration);
      this.particles.push(p);
    }
  }

  /** Dead: the particles go back to the pool, and this explosion draws nothing any more. */
  override destroy(): void {
    if (!this.alive) return;
    super.destroy();
    for (const p of this.particles) if (pool.length < POOL_MAX) pool.push(p);
    this.particles = [];
  }

  override update(dt: number): void {
    this.age += dt;
    const damping = Math.max(0, 1 - 1.8 * dt);
    for (const p of this.particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= damping;
      p.vy *= damping;
      p.life -= dt;
    }
    if (this.age >= this.duration) this.destroy();
  }
}
