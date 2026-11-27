import { Bus } from "../bus.ts";
import { asEntityId, type EntityId, type PlayerId } from "../ids.ts";
import { ARENA, wrapPosition } from "./arena.ts";
import type { ArenaDef } from "./arenas.ts";
import type { Asteroid } from "./asteroid.ts";
import { Bullet } from "./bullet.ts";
import { findCollisionsNaive } from "./collision.ts";
import { type Controls, IDLE, isHold, type StepInput } from "./controls.ts";
import { Entity, type EntityKind } from "./entity.ts";
import type { GameEvent, GameEventInput, GameEvents } from "./events.ts";
import type { Explosion } from "./explosion.ts";
import { homingSystem } from "./homing.ts";
import type { Pickup } from "./pickup.ts";
import { mulberry32, type Random } from "./random.ts";
import { type CollisionRule, RULES, resolveCollision } from "./rules.ts";
import type { Ship } from "./ship.ts";

/** Everything that can live in a World: a discriminated union on `kind`. */
export type AnyEntity = Ship | Bullet | Asteroid | Pickup | Explosion;
/** The member of AnyEntity with that kind: `EntityOf<"ship">` is Ship. */
export type EntityOf<K extends EntityKind> = Extract<AnyEntity, { kind: K }>;

/** Detects overlapping pairs; swappable (Lab 7: spatial hash). */
export type Broadphase = (
  entities: readonly AnyEntity[],
  arena: { readonly width: number; readonly height: number },
) => Array<readonly [AnyEntity, AnyEntity]>;

/** A player outlives their ships: score and stats stay here, the ship entity comes and goes. */
export interface PlayerRecord {
  readonly id: PlayerId;
  name: string;
  readonly bot: boolean;
  score: number;
  kills: number;
  deaths: number;
  shipId: EntityId | null;
  /** The player left the match (a pending respawn timer checks this). */
  left: boolean;
}

/** Optional system that runs once per step after collisions (game.ts: asteroids and pickups). */
export interface Director {
  update(world: World, dt: number): void;
}

export interface WorldOptions {
  width?: number;
  height?: number;
  seed?: number;
  broadphase?: Broadphase;
  rules?: readonly CollisionRule[];
}

interface Timer {
  readonly at: number;
  readonly fn: (world: World) => void;
}

/**
 * The entity store, the simulation step and the event bus (World extends Bus<GameEvents>: it emits
 * "fired", "hit", "exploded", "kill", "score", "pickup" with typed payloads — events.ts).
 *
 * Entities live in a Map<EntityId, AnyEntity> (ids come from the world's own counter, see
 * #allocateId): `size` is real, insertion order is the iteration order (so every run updates
 * entities in the same order — determinism), and there are no inherited keys like "constructor".
 *
 * Nothing is added to or removed from the Map while it is being iterated:
 *  - despawn is deferred: `destroy()` only marks the entity dead, the sweep at the end of the step
 *    removes it;
 *  - spawn during a step (a bullet fired in Ship.update) goes to a pending list and is added after
 *    the sweep, so a new bullet is not updated in the step that created it.
 */
export class World extends Bus<GameEvents> {
  #entities = new Map<EntityId, AnyEntity>();
  #pending: AnyEntity[] = [];
  #timers: Timer[] = [];
  #stepping = false;
  #lastId = 0;

  readonly width: number;
  readonly height: number;
  readonly seed: number;
  readonly random: Random;
  /** Swappable collision detection. */
  broadphase: Broadphase;
  /** What a collision of two kinds means. */
  rules: readonly CollisionRule[];
  time = 0;
  tick = 0;
  readonly players = new Map<PlayerId, PlayerRecord>();
  /** What happened during the last step (the server turns it into protocol events). */
  events: GameEvent[] = [];
  /** Optional system that spawns asteroids and pickups. */
  director: Director | null = null;
  /** The arena this world was created for (game.ts), if any. */
  arena: ArenaDef | null = null;
  readonly stats = { pairs: 0, entities: 0 };

  constructor({
    width = ARENA.width,
    height = ARENA.height,
    seed = 1,
    broadphase = findCollisionsNaive,
    rules = RULES,
  }: WorldOptions = {}) {
    super();
    this.width = width;
    this.height = height;
    this.seed = seed;
    this.random = mulberry32(seed);
    this.broadphase = broadphase;
    this.rules = rules;
  }

  get size(): number {
    return this.#entities.size;
  }

  spawn<E extends AnyEntity>(entity: E): E {
    Entity.adopt(entity, this.#allocateId());
    entity.world = this;
    if (this.#stepping) this.#pending.push(entity);
    else this.#entities.set(entity.id, entity);
    return entity;
  }

  /**
   * The next free id in 1..65535: unique among the entities of this world, and small enough for the
   * binary snapshot's u16. After 65535 it wraps and skips ids still in use.
   */
  #allocateId(): EntityId {
    for (;;) {
      this.#lastId = (this.#lastId % 65535) + 1;
      const id = asEntityId(this.#lastId);
      if (!this.#entities.has(id) && !this.#pending.some((e) => e.id === id)) return id;
    }
  }

  /** Deferred: marks the entity dead; it disappears at the end of the current (or next) step. */
  despawn(id: EntityId): AnyEntity | undefined {
    const e = this.#entities.get(id);
    e?.destroy();
    return e;
  }

  get(id: EntityId | null | undefined): AnyEntity | undefined {
    return id == null ? undefined : this.#entities.get(id);
  }

  /**
   * The Map's own iterator, not a generator: `yield*` allocated an iterator result per entity per
   * loop, and the simulation loops over the world a dozen times per step (Lab 7: 13 % of the
   * offline game's allocations). V8 optimises a Map iterator in a for-of; a generator it can't.
   */
  [Symbol.iterator](): MapIterator<AnyEntity> {
    return this.#entities.values();
  }

  /** Lazy filter: no intermediate array; stops as soon as the caller stops. */
  *ofKind<K extends EntityKind>(kind: K): Generator<EntityOf<K>> {
    for (const e of this) if (e.alive && isKind(e, kind)) yield e;
  }

  count(kind: EntityKind): number {
    let n = 0;
    for (const _ of this.ofKind(kind)) n += 1;
    return n;
  }

  /** Runs `fn` after `seconds` of simulated time (not setTimeout: the game can pause or run faster). */
  after(seconds: number, fn: (world: World) => void): void {
    this.#timers.push({ at: this.time + seconds, fn });
  }

  /**
   * Something happened that other parts of the game may care about (sound, HUD). The simulation
   * only records and emits; it never imports who listens. Listeners must not change the world.
   */
  record(input: GameEventInput): void {
    const event: GameEvent = { ...input, time: this.time };
    this.events.push(event);
    this.emit(event.type, event);
  }

  step(dt: number, inputs: ReadonlyMap<PlayerId, StepInput> = new Map()): void {
    this.#stepping = true;
    this.events = [];
    // Map.forEach, not for-of: no iterator result object per entity per loop (Lab 7, see README)
    const entities = this.#entities;
    entities.forEach(savePrevious);

    for (const player of this.players.values()) {
      const ship = this.get(player.shipId);
      if (ship?.kind !== "ship" || !ship.alive) continue;
      const input = inputs.get(player.id) ?? IDLE;
      ship.held = isHold(input);
      ship.controls = isHold(input) ? IDLE : input;
    }

    homingSystem(this, dt);
    entities.forEach((e) => {
      if (e.alive) e.update(dt);
    });
    entities.forEach((e) => {
      e.pos = wrapPosition(e.pos, this);
    });

    const pairs = this.broadphase(this.#collidables(), this);
    for (const [a, b] of pairs) resolveCollision(this, a, b);

    this.time += dt;
    this.tick += 1;
    this.#runTimers();
    this.director?.update(this, dt);

    this.#sweep();
    this.#stepping = false;
    for (const e of this.#pending) this.#entities.set(e.id, e);
    this.#pending.length = 0;
    this.stats.pairs = pairs.length;
    this.stats.entities = this.#entities.size;
  }

  #collidables(): AnyEntity[] {
    const out: AnyEntity[] = [];
    this.#entities.forEach((e) => {
      if (e.alive && e.collides) out.push(e);
    });
    return out;
  }

  /** Calls `fn` for every entity, in iteration order, without an iterator (the hot loops use it). */
  forEachEntity(fn: (e: AnyEntity) => void): void {
    this.#entities.forEach((e) => {
      fn(e);
    });
  }

  #runTimers(): void {
    const due = this.#timers.filter((t) => t.at <= this.time + 1e-9);
    if (!due.length) return;
    this.#timers = this.#timers.filter((t) => t.at > this.time + 1e-9);
    for (const t of due) t.fn(this);
  }

  #sweep(): void {
    // values(), not entries(): `for (const [id, e] of map)` builds a [key, value] array per entity
    for (const e of this.#entities.values()) {
      if (e.alive) continue;
      this.#entities.delete(e.id); // deleting the entry being visited is well-defined
      if (e.kind === "bullet") Bullet.release(e); // Lab 7: back to the pool
    }
  }
}

function savePrevious(e: AnyEntity): void {
  e.savePrevious();
}

/** Type guard: narrows an entity to the member of the union with that kind. */
export function isKind<K extends EntityKind>(e: AnyEntity, kind: K): e is EntityOf<K> {
  return e.kind === kind;
}

export type { Controls };
