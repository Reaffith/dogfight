import { Entity } from "./entity.js";

/** Sizes: a destroyed asteroid splits into two of the next size; small ones just break. */
export const ASTEROID = Object.freeze({
  large: Object.freeze({ radius: 42, hp: 60, score: 20, splitInto: "medium" }),
  medium: Object.freeze({ radius: 26, hp: 40, score: 50, splitInto: "small" }),
  small: Object.freeze({ radius: 15, hp: 20, score: 100, splitInto: null }),
});

/** A drifting, spinning rock. Bounces off other asteroids and ships (sim/rules.js). */
export class Asteroid extends Entity {
  #hp;

  constructor({ x, y, vx = 0, vy = 0, size = "large", spin = 0, shape = 1 }) {
    const spec = ASTEROID[size];
    super({ x, y, vx, vy, radius: spec.radius, kind: "asteroid" });
    this.size = size;
    this.spin = spin; // rad/s, visual
    this.shape = shape; // seed for the renderer's outline
    this.#hp = spec.hp;
  }

  get hp() {
    return this.#hp;
  }

  get mass() {
    return this.radius * this.radius;
  }

  update(dt) {
    super.update(dt);
    this.angle += this.spin * dt;
  }

  /** Returns true if this hit destroyed the asteroid. */
  damage(amount) {
    if (!this.alive) return false;
    this.#hp -= amount;
    if (this.#hp <= 0) {
      this.destroy();
      return true;
    }
    return false;
  }
}
