/**
 * The player's ship: Lab 1 physics, now as `class Ship extends Entity` (one level of inheritance).
 * `integrate` stays a pure function of (body, controls, dt) — the class only stores state and wires it.
 *
 * Units: world pixels, seconds, radians. angle = 0 points along +x, the y axis points down.
 */
import { asSeq, type PlayerId } from "../ids.ts";
import { Bullet } from "./bullet.ts";
import { type Controls, IDLE } from "./controls.ts";
import { Entity } from "./entity.ts";
import { homing } from "./homing.ts";
import type { EffectName } from "./pickup.ts";
import { Vector2 } from "./vector.ts";

/** Tuning of the ship (a type, so the Lab 5 experiment can pass a modified copy to integrate). */
export interface ShipParams {
  readonly turnRate: number;
  readonly thrust: number;
  readonly reverse: number;
  readonly drag: number;
  readonly maxSpeed: number;
  readonly radius: number;
  readonly hp: number;
  readonly spawnShield: number;
  readonly hitShield: number;
}

export const SHIP: ShipParams = Object.freeze({
  turnRate: 3.4, // rad/s ≈ 195°/s: a full turn in ~1.8 s
  thrust: 380, // px/s² along the heading
  reverse: 140, // px/s² backwards ("brake")
  drag: 0.55, // 1/s, linear: speed loses 55% per second with no thrust
  maxSpeed: 480, // px/s, hard cap
  radius: 14, // px
  hp: 100,
  spawnShield: 1.5, // s of invulnerability after (re)spawn
  hitShield: 0.5, // s of invulnerability after a hit, so one overlap is not ten hits
});

export const WEAPON: Readonly<{
  cooldown: number;
  rapidCooldown: number;
  bulletSpeed: number;
  bulletTtl: number;
  damage: number;
  muzzle: number;
}> = Object.freeze({
  cooldown: 0.25, // s between shots (4 shots/s)
  rapidCooldown: 0.09, // with the "rapid" pickup (~11 shots/s)
  bulletSpeed: 560, // px/s on top of the ship's own velocity
  bulletTtl: 1.1, // s
  damage: 20,
  muzzle: 22, // px from the ship's centre to the nose
});

/** Keeps an angle in (-π, π]. */
export function normalizeAngle(a: number): number {
  const twoPi = 2 * Math.PI;
  let r = a % twoPi;
  if (r <= -Math.PI) r += twoPi;
  else if (r > Math.PI) r -= twoPi;
  return r;
}

/**
 * One physics step: rotation → thrust along the heading → drag → speed cap → position
 * (semi-implicit Euler). Pure: reads { pos, vel, angle }, returns a new { pos, vel, angle }.
 */
export interface Body {
  readonly pos: Vector2;
  readonly vel: Vector2;
  readonly angle: number;
}

export type Integrator = (body: Body, controls: Controls, dt: number) => Body;

export function integrate(body: Body, controls: Controls, dt: number, p: ShipParams = SHIP): Body {
  const angle = normalizeAngle(body.angle + controls.turn * p.turnRate * dt);
  let accel = 0;
  if (controls.thrust) accel = p.thrust;
  else if (controls.brake) accel = -p.reverse;
  const vel = body.vel
    .add(Vector2.fromAngle(angle, accel * dt))
    .scale(Math.max(0, 1 - p.drag * dt))
    .clampLength(p.maxSpeed);
  return { pos: body.pos.add(vel.scale(dt)), vel, angle };
}

export interface ShipOptions {
  x?: number | undefined;
  y?: number | undefined;
  angle?: number | undefined;
  playerId?: PlayerId | null | undefined;
}

export class Ship extends Entity {
  readonly kind = "ship";
  #hp = SHIP.hp;
  #cooldown = 0;
  playerId: PlayerId | null;
  controls: Controls = IDLE;
  /** The server has no input for this tick (controls.HOLD): the ship is not stepped. */
  held = false;
  thrust = false;
  /** Seconds of invulnerability left. */
  invulnerable: number = SHIP.spawnShield;
  /** Pickup effects: name -> seconds left. */
  effects = new Map<EffectName, number>();

  constructor({ x, y, angle = -Math.PI / 2, playerId = null }: ShipOptions = {}) {
    super({ x, y, angle, radius: SHIP.radius });
    this.playerId = playerId;
  }

  /** Public read access to the private #hp: there is no setter, `ship.hp = 100` throws. */
  get hp(): number {
    return this.#hp;
  }

  /** Seconds until the weapon can fire again (read-only; snapshots send it for bullet prediction). */
  get cooldown(): number {
    return this.#cooldown;
  }

  override update(dt: number): void {
    if (this.held) return; // the server has no input for this tick (controls.HOLD)
    const next = integrate(this, this.controls, dt);
    this.pos = next.pos;
    this.vel = next.vel;
    this.angle = next.angle;
    this.thrust = this.controls.thrust;
    this.#cooldown = Math.max(0, this.#cooldown - dt);
    this.invulnerable = Math.max(0, this.invulnerable - dt);
    // forEach, not for-of over entries: no [name, left] array per effect per step (Lab 7)
    this.effects.forEach((left, name, effects) => {
      if (left <= dt)
        effects.delete(name); // deleting the current entry while iterating is safe
      else effects.set(name, left - dt);
    });
    if (this.controls.fire) this.fire();
  }

  /**
   * Spawns a bullet from the nose with the ship's velocity added. Returns the bullet, or null while
   * the weapon is cooling down. Uses `this` — pass it around as `() => ship.fire()`, not `ship.fire`.
   */
  fire(): Bullet | null {
    // Lab 6: `world` is null until World.spawn; TypeScript refused `this.world.spawn` without a check
    const world = this.world;
    if (this.#cooldown > 0 || !this.alive || !world) return null;
    this.#cooldown = this.effects.has("rapid") ? WEAPON.rapidCooldown : WEAPON.cooldown;
    const dir = Vector2.fromAngle(this.angle);
    const pos = this.pos.add(dir.scale(WEAPON.muzzle));
    const vel = this.vel.add(dir.scale(WEAPON.bulletSpeed));
    const bullet = Bullet.take({
      x: pos.x,
      y: pos.y,
      vx: vel.x,
      vy: vel.y,
      ownerId: this.playerId,
      ttl: WEAPON.bulletTtl,
      damage: WEAPON.damage,
      seq: this.controls.seq ?? asSeq(0), // which input fired it: the client matches its predicted bullet by this
    });
    if (this.effects.has("homing")) {
      bullet.homing = homing({
        targets: ["ship", "asteroid"],
        turnRate: 4,
        range: 420,
        ignorePlayer: this.playerId,
      });
    }
    world.spawn(bullet);
    world.record({
      type: "fired",
      playerId: this.playerId,
      x: pos.x,
      y: pos.y,
      homing: bullet.homing != null,
    });
    return bullet;
  }

  /** Applies damage unless shielded; returns true if this hit destroyed the ship. */
  damage(amount: number): boolean {
    if (!this.alive || this.invulnerable > 0 || this.effects.has("shield")) return false;
    this.#hp = Math.max(0, this.#hp - amount);
    this.invulnerable = SHIP.hitShield;
    if (this.#hp === 0) {
      this.destroy();
      return true;
    }
    return false;
  }
}
