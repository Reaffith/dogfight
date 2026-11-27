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
 * A burst of particles. One Explosion entity owns many short-lived particle objects (plain
 * { x, y, vx, vy, life }): dozens of allocations per kill, which Lab 7 will look at with a profiler.
 * Not collidable.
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
    this.particles = Array.from({ length: count }, () => {
      const angle = range(random, 0, Math.PI * 2);
      const s = range(random, speed * 0.2, speed);
      return {
        x,
        y,
        vx: vx * 0.4 + Math.cos(angle) * s,
        vy: vy * 0.4 + Math.sin(angle) * s,
        life: range(random, duration * 0.4, duration),
      };
    });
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
