import { Entity } from "./entity.js";
import { range } from "./random.js";

/**
 * A burst of particles. One Explosion entity owns many short-lived particle objects (plain
 * { x, y, vx, vy, life }): dozens of allocations per kill, which Lab 7 will look at with a profiler.
 * Not collidable.
 */
export class Explosion extends Entity {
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
  }) {
    super({ x, y, vx, vy, kind: "explosion" });
    this.collides = false;
    this.tint = tint;
    this.duration = duration;
    this.age = 0;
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

  update(dt) {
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
