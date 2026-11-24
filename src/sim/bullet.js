import { Entity } from "./entity.js";

/** A shot. Flies straight (unless it carries a homing component) and dies after `ttl` seconds. */
export class Bullet extends Entity {
  constructor({ x, y, vx, vy, ownerId = null, ttl = 1, damage = 20 }) {
    super({ x, y, vx, vy, angle: Math.atan2(vy, vx), radius: 3, kind: "bullet" });
    this.ownerId = ownerId; // player id: a bullet never hits its owner's ship
    this.ttl = ttl;
    this.damage = damage;
  }

  update(dt) {
    super.update(dt);
    this.angle = this.vel.angle();
    this.ttl -= dt;
    if (this.ttl <= 0) this.destroy();
  }
}
