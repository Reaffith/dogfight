import { Vector2 } from "./vector.js";

/**
 * Base class for everything that lives in the World. Holds what every entity shares — identity,
 * position, velocity, heading, collision radius, liveness, kind — and a default update (drift).
 *
 * Inheritance stops here: Ship, Bullet, Asteroid, Pickup and Explosion extend Entity directly,
 * one level. Features that cut across kinds (homing, pickup effects) are components — plain data
 * fields that systems look for (`if (e.homing)`), see sim/homing.js and the README.
 */
export class Entity {
  static #nextId = 1;
  #id = Entity.#nextId++;

  /** @param {{x?:number,y?:number,vx?:number,vy?:number,angle?:number,radius?:number,kind?:string}} o */
  constructor({ x = 0, y = 0, vx = 0, vy = 0, angle = 0, radius = 0, kind = "entity" } = {}) {
    this.pos = new Vector2(x, y);
    this.vel = new Vector2(vx, vy);
    this.angle = angle;
    this.radius = radius;
    this.kind = kind;
    this.alive = true;
    this.collides = radius > 0; // takes part in the collision system
    this.world = null; // set by World.spawn
    // previous state for the renderer (Vector2 is immutable, so keeping the reference is enough)
    this.prevPos = this.pos;
    this.prevAngle = angle;
    // components (composition, Lab 2 M4)
    this.homing = null;
  }

  /** Read-only: there is no setter, and the field behind it is private. */
  get id() {
    return this.#id;
  }

  /**
   * World.spawn gives the entity an id from the world's own counter, so ids depend only on what
   * happened in that world (determinism across processes) and fit the snapshot's u16 (Lab 5).
   * A static method may touch #id of any instance; nothing but World calls it.
   */
  static adopt(entity, id) {
    entity.#id = id;
  }

  /** Called by World at the start of every step, before anything moves. */
  savePrevious() {
    this.prevPos = this.pos;
    this.prevAngle = this.angle;
  }

  /** Default behaviour: drift with constant velocity. */
  update(dt) {
    this.pos = this.pos.add(this.vel.scale(dt));
  }

  /** Marks the entity dead; World removes it at the end of the step (deferred despawn). */
  destroy() {
    this.alive = false;
  }
}
