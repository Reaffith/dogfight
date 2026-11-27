import { asEntityId, type EntityId } from "../ids.ts";
import type { Homing } from "./homing.ts";
import type { PickupComponent } from "./pickup.ts";
import { Vector2 } from "./vector.ts";
import type { World } from "./world.ts";

export const ENTITY_KINDS = ["ship", "bullet", "asteroid", "pickup", "explosion"] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export interface EntityOptions {
  x?: number | undefined;
  y?: number | undefined;
  vx?: number | undefined;
  vy?: number | undefined;
  angle?: number | undefined;
  radius?: number | undefined;
}

/**
 * Base class for everything that lives in the World. Holds what every entity shares — identity,
 * position, velocity, heading, collision radius, liveness — and a default update (drift).
 *
 * Inheritance stops here: Ship, Bullet, Asteroid, Pickup and Explosion extend Entity directly,
 * one level. Features that cut across kinds (homing, pickup effects) are components — plain data
 * fields that systems look for (`if (e.homing)`), see sim/homing.ts and the README.
 *
 * Lab 6: `kind` is abstract here and a string literal in each subclass ("ship", "bullet", …), so
 * `AnyEntity` (world.ts) is a discriminated union: `if (e.kind === "ship")` narrows `e` to Ship.
 */
export abstract class Entity {
  static #nextId = 1;
  #id: EntityId = Entity.#takeId();

  abstract readonly kind: EntityKind;
  pos: Vector2;
  vel: Vector2;
  angle: number;
  radius: number;
  alive = true;
  /** Takes part in the collision system. */
  collides: boolean;
  /** Set by World.spawn. */
  world: World | null = null;
  // previous state for the renderer (Vector2 is immutable, so keeping the reference is enough)
  prevPos: Vector2;
  prevAngle: number;
  // components (composition, Lab 2 M4): every entity has the slots, most leave them empty
  homing: Homing | null = null;
  pickup: PickupComponent | null = null;

  constructor({ x = 0, y = 0, vx = 0, vy = 0, angle = 0, radius = 0 }: EntityOptions = {}) {
    this.pos = new Vector2(x, y);
    this.vel = new Vector2(vx, vy);
    this.angle = angle;
    this.radius = radius;
    this.collides = radius > 0;
    this.prevPos = this.pos;
    this.prevAngle = angle;
  }

  /**
   * Lab 7: puts a pooled entity back into the state its constructor gives a new one (Bullet.take).
   * Every field the constructor sets is set here, in the same order: the reused object keeps its
   * hidden class, and nothing from its previous life (world, components) leaks into the next one.
   */
  protected reinit({ x = 0, y = 0, vx = 0, vy = 0, angle = 0, radius = 0 }: EntityOptions): void {
    this.pos = new Vector2(x, y);
    this.vel = new Vector2(vx, vy);
    this.angle = angle;
    this.radius = radius;
    this.alive = true;
    this.collides = radius > 0;
    this.world = null;
    this.prevPos = this.pos;
    this.prevAngle = angle;
    this.homing = null;
    this.pickup = null;
  }

  /** A provisional id until World.spawn gives the entity one from the world's own counter. */
  static #takeId(): EntityId {
    const id = Entity.#nextId;
    Entity.#nextId = (Entity.#nextId % 0xffff) + 1;
    return asEntityId(id);
  }

  /** Read-only: there is no setter, and the field behind it is private. */
  get id(): EntityId {
    return this.#id;
  }

  /**
   * World.spawn gives the entity an id from the world's own counter, so ids depend only on what
   * happened in that world (determinism across processes) and fit the snapshot's u16 (Lab 5).
   * A static method may touch #id of any instance; nothing but World calls it.
   */
  static adopt(entity: Entity, id: EntityId): void {
    entity.#id = id;
  }

  /** Called by World at the start of every step, before anything moves. */
  savePrevious(): void {
    this.prevPos = this.pos;
    this.prevAngle = this.angle;
  }

  /** Default behaviour: drift with constant velocity. */
  update(dt: number): void {
    this.pos = this.pos.add(this.vel.scale(dt));
  }

  /** Marks the entity dead; World removes it at the end of the step (deferred despawn). */
  destroy(): void {
    this.alive = false;
  }
}
