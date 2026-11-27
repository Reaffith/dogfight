import { Entity } from "./entity.ts";

export const ASTEROID_SIZES = ["large", "medium", "small"] as const;
export type AsteroidSize = (typeof ASTEROID_SIZES)[number];

export interface AsteroidSpec {
  readonly radius: number;
  readonly hp: number;
  readonly score: number;
  /** A destroyed asteroid splits into two of this size; null = it just breaks. */
  readonly splitInto: AsteroidSize | null;
}

/** Sizes: a destroyed asteroid splits into two of the next size; small ones just break. */
export const ASTEROID: Readonly<Record<AsteroidSize, AsteroidSpec>> = Object.freeze({
  large: Object.freeze({ radius: 42, hp: 60, score: 20, splitInto: "medium" }),
  medium: Object.freeze({ radius: 26, hp: 40, score: 50, splitInto: "small" }),
  small: Object.freeze({ radius: 15, hp: 20, score: 100, splitInto: null }),
});

export interface AsteroidOptions {
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  size?: AsteroidSize;
  spin?: number;
  shape?: number;
}

/** A drifting, spinning rock. Bounces off other asteroids and ships (sim/rules.ts). */
export class Asteroid extends Entity {
  readonly kind = "asteroid";
  #hp: number;
  size: AsteroidSize;
  /** rad/s, visual. */
  spin: number;
  /** Seed for the renderer's outline. */
  shape: number;

  constructor({ x, y, vx = 0, vy = 0, size = "large", spin = 0, shape = 1 }: AsteroidOptions) {
    const spec = ASTEROID[size];
    super({ x, y, vx, vy, radius: spec.radius });
    this.size = size;
    this.spin = spin;
    this.shape = shape;
    this.#hp = spec.hp;
  }

  get hp(): number {
    return this.#hp;
  }

  get mass(): number {
    return this.radius * this.radius;
  }

  override update(dt: number): void {
    super.update(dt);
    this.angle += this.spin * dt;
  }

  /** Returns true if this hit destroyed the asteroid. */
  damage(amount: number): boolean {
    if (!this.alive) return false;
    this.#hp -= amount;
    if (this.#hp <= 0) {
      this.destroy();
      return true;
    }
    return false;
  }
}
