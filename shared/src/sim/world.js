import { ARENA, wrapPosition } from "./arena.js";
import { findCollisionsNaive } from "./collision.js";
import { HOLD, IDLE } from "./controls.js";
import { Entity } from "./entity.js";
import { homingSystem } from "./homing.js";
import { mulberry32 } from "./random.js";
import { RULES, resolveCollision } from "./rules.js";

/**
 * The entity store, the simulation step and the event bus (World extends EventTarget: it dispatches
 * "fired", "hit", "exploded", "kill", "score", "pickup" as CustomEvents).
 *
 * Entities live in a Map<id, Entity> (ids come from the world's own counter, see #allocateId): numeric keys stay numbers, `size` is real, insertion order is
 * the iteration order (so every run updates entities in the same order — determinism), and there are
 * no inherited keys like "constructor".
 *
 * Nothing is added to or removed from the Map while it is being iterated:
 *  - despawn is deferred: `destroy()` only marks the entity dead, the sweep at the end of the step
 *    removes it;
 *  - spawn during a step (a bullet fired in Ship.update) goes to a pending list and is added after
 *    the sweep, so a new bullet is not updated in the step that created it.
 */
export class World extends EventTarget {
  #entities = new Map();
  #pending = [];
  #timers = [];
  #stepping = false;
  #lastId = 0;

  constructor({
    width = ARENA.width,
    height = ARENA.height,
    seed = 1,
    broadphase = findCollisionsNaive,
    rules = RULES,
  } = {}) {
    super();
    this.width = width;
    this.height = height;
    this.seed = seed;
    this.random = mulberry32(seed);
    this.broadphase = broadphase; // swappable collision detection
    this.rules = rules; // what a collision of two kinds means
    this.time = 0;
    this.tick = 0;
    this.players = new Map(); // playerId -> { id, name, score, kills, deaths, shipId }
    this.events = []; // what happened during the last step (HUD feed, sounds in Lab 3)
    this.director = null; // optional system that spawns asteroids and pickups
    this.stats = { pairs: 0, entities: 0 };
  }

  get size() {
    return this.#entities.size;
  }

  spawn(entity) {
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
  #allocateId() {
    for (;;) {
      this.#lastId = (this.#lastId % 65535) + 1;
      const id = this.#lastId;
      if (!this.#entities.has(id) && !this.#pending.some((e) => e.id === id)) return id;
    }
  }

  /** Deferred: marks the entity dead; it disappears at the end of the current (or next) step. */
  despawn(id) {
    const e = this.#entities.get(id);
    e?.destroy();
    return e;
  }

  get(id) {
    return this.#entities.get(id);
  }

  *[Symbol.iterator]() {
    yield* this.#entities.values();
  }

  /** Lazy filter: no intermediate array; stops as soon as the caller stops. */
  *ofKind(kind) {
    for (const e of this) if (e.alive && e.kind === kind) yield e;
  }

  count(kind) {
    let n = 0;
    for (const _ of this.ofKind(kind)) n += 1;
    return n;
  }

  /** Runs `fn` after `seconds` of simulated time (not setTimeout: the game can pause or run faster). */
  after(seconds, fn) {
    this.#timers.push({ at: this.time + seconds, fn });
  }

  /**
   * Something happened that other parts of the game may care about (sound, HUD). The simulation
   * only dispatches; it never imports who listens. Listeners must not change the world.
   */
  emit(type, data = {}) {
    const event = { type, time: this.time, ...data };
    this.events.push(event);
    this.dispatchEvent(new CustomEvent(type, { detail: event }));
  }

  step(dt, inputs = new Map()) {
    this.#stepping = true;
    this.events = [];
    for (const e of this) e.savePrevious();

    for (const player of this.players.values()) {
      const ship = this.get(player.shipId);
      if (!ship?.alive) continue;
      const controls = inputs.get(player.id) ?? IDLE;
      ship.held = controls === HOLD;
      ship.controls = ship.held ? IDLE : controls;
    }

    homingSystem(this, dt);
    for (const e of this) if (e.alive) e.update(dt, this);
    for (const e of this) e.pos = wrapPosition(e.pos, this);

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

  #collidables() {
    const out = [];
    for (const e of this) if (e.alive && e.collides) out.push(e);
    return out;
  }

  #runTimers() {
    const due = this.#timers.filter((t) => t.at <= this.time + 1e-9);
    if (!due.length) return;
    this.#timers = this.#timers.filter((t) => t.at > this.time + 1e-9);
    for (const t of due) t.fn(this);
  }

  #sweep() {
    for (const [id, e] of this.#entities) {
      if (!e.alive) this.#entities.delete(id); // deleting the entry being visited is well-defined
    }
  }
}
