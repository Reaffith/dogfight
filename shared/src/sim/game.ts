import { asPlayerId, type PlayerId } from "../ids.ts";
import type { ArenaDef } from "./arenas.ts";
import { Asteroid, type AsteroidSize } from "./asteroid.ts";
import { homing } from "./homing.ts";
import { EFFECT_NAMES, type EffectName, Pickup } from "./pickup.ts";
import { addPlayer, findSafeSpot, type Spot, spawnShipFor } from "./players.ts";
import { range } from "./random.ts";
import { Vector2 } from "./vector.ts";
import { type Director, World } from "./world.ts";

const ROCK_WEIGHT: Readonly<Record<AsteroidSize, number>> = { large: 4, medium: 2, small: 1 };

/** The offline game's two players. */
export const LOCAL_PLAYER: PlayerId = asPlayerId("p1");
export const BOT_PLAYER: PlayerId = asPlayerId("bot");

/** The arena a match is played in. Rooms in the lobby point to one of public/assets/arenas/*.json. */
export const DEFAULT_ARENA: ArenaDef = Object.freeze({
  id: "classic",
  name: "Classic",
  width: 1600,
  height: 900,
  asteroids: 5, // large asteroids at the start
  hunters: 1, // how many of them hunt ships
  rockBudget: 20, // the director keeps about this much rock on the field (large = 4, medium = 2, small = 1)
  pickupEvery: 9, // s between pickup drops
  maxPickups: 2,
});
const ASTEROID_EVERY = 4; // s between new asteroids when below budget
const HUNTER_EVERY = 3; // every 3rd new large asteroid hunts ships

export function spawnAsteroid(
  world: World,
  {
    size = "large",
    hunter = false,
    at = null,
  }: { size?: AsteroidSize; hunter?: boolean; at?: Spot | null } = {},
): Asteroid {
  const spot = at ?? findSafeSpot(world, 260);
  const vel = Vector2.fromAngle(
    range(world.random, -Math.PI, Math.PI),
    range(world.random, 30, 80),
  );
  const asteroid = new Asteroid({
    x: spot.x,
    y: spot.y,
    vx: vel.x,
    vy: vel.y,
    size,
    spin: range(world.random, -0.8, 0.8),
    shape: Math.floor(world.random() * 1e6),
  });
  // a hunter is an ordinary Asteroid with a homing component — no HuntingAsteroid class
  if (hunter) asteroid.homing = homing({ targets: ["ship"], turnRate: 0.35, range: 650 });
  return world.spawn(asteroid);
}

export function spawnPickup(world: World, effect: EffectName | null = null): Pickup {
  // EFFECT_NAMES has the order Object.keys(PICKUP.effects) had: the same random draw picks the same effect
  const chosen =
    effect ?? EFFECT_NAMES[Math.floor(world.random() * EFFECT_NAMES.length)] ?? "shield";
  const spot = findSafeSpot(world, 120);
  return world.spawn(new Pickup({ x: spot.x, y: spot.y, effect: chosen }));
}

/** Game rules that are not physics: keeps asteroids coming and drops pickups. */
export function createDirector(arena: ArenaDef = DEFAULT_ARENA): Director {
  let asteroidTimer = ASTEROID_EVERY;
  let pickupTimer = 5;
  let spawned = 0;
  return {
    update(world, dt) {
      asteroidTimer -= dt;
      pickupTimer -= dt;
      let rock = 0;
      for (const a of world.ofKind("asteroid")) rock += ROCK_WEIGHT[a.size];
      if (asteroidTimer <= 0 && rock + ROCK_WEIGHT.large <= arena.rockBudget) {
        spawned += 1;
        spawnAsteroid(world, { hunter: arena.hunters > 0 && spawned % HUNTER_EVERY === 0 });
        asteroidTimer = ASTEROID_EVERY;
      }
      if (pickupTimer <= 0) {
        if (world.count("pickup") < arena.maxPickups) spawnPickup(world);
        pickupTimer = arena.pickupEvery;
      }
    },
  };
}

/**
 * An arena with its asteroids and its director but no players: what a server match (Lab 5) starts
 * from. Players join and leave while it runs (players.js: addPlayer, spawnShipFor, removePlayer).
 */
export function createArena({
  seed = 2026,
  arena = DEFAULT_ARENA,
}: {
  seed?: number;
  arena?: ArenaDef;
} = {}): World {
  const world = new World({ seed, width: arena.width, height: arena.height });
  world.arena = arena;
  for (let i = 0; i < arena.asteroids; i++) {
    spawnAsteroid(world, { hunter: i >= arena.asteroids - arena.hunters });
  }
  world.director = createDirector(arena);
  return world;
}

/**
 * A new match in `arena`: you, a bot, the arena's asteroids (some of them hunt ships), a director.
 * `sandbox` is Lab 1's empty arena with one ship in the centre (used by the Lab 1 experiments).
 */
export function createGame({
  seed = 2026,
  sandbox = false,
  arena = DEFAULT_ARENA,
}: {
  seed?: number;
  sandbox?: boolean;
  arena?: ArenaDef;
} = {}): World {
  const world = new World({ seed, width: arena.width, height: arena.height });
  world.arena = arena;
  addPlayer(world, { id: LOCAL_PLAYER, name: "You" });
  if (sandbox) {
    spawnShipFor(world, LOCAL_PLAYER, {
      x: world.width / 2,
      y: world.height / 2,
      angle: -Math.PI / 2,
    });
    return world;
  }
  addPlayer(world, { id: BOT_PLAYER, name: "Bot", bot: true });
  spawnShipFor(world, LOCAL_PLAYER, {
    x: world.width * 0.3,
    y: world.height / 2,
    angle: -Math.PI / 2,
  });
  spawnShipFor(world, BOT_PLAYER, { x: world.width * 0.7, y: world.height / 2, angle: Math.PI });
  for (let i = 0; i < arena.asteroids; i++) {
    spawnAsteroid(world, { hunter: i >= arena.asteroids - arena.hunters });
  }
  world.director = createDirector(arena);
  return world;
}
