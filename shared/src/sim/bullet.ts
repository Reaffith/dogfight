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

  override update(dt: number): void {
    super.update(dt);
    this.angle = this.vel.angle();
    this.ttl -= dt;
    if (this.ttl <= 0) this.destroy();
  }
}
