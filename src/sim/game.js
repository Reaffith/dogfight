import { Asteroid } from "./asteroid.js";
import { homing } from "./homing.js";
import { PICKUP, Pickup } from "./pickup.js";
import { addPlayer, findSafeSpot, spawnShipFor } from "./players.js";
import { range } from "./random.js";
import { Vector2 } from "./vector.js";
import { World } from "./world.js";

const ROCK_WEIGHT = { large: 4, medium: 2, small: 1 };
const DIRECTOR = Object.freeze({
  rockBudget: 20, // keep the field at about five large asteroids' worth of rock
  asteroidEvery: 4, // s between new asteroids when below budget
  hunterEvery: 3, // every 3rd new large asteroid hunts ships
  pickupEvery: 9, // s
  maxPickups: 2,
});

export function spawnAsteroid(world, { size = "large", hunter = false, at = null } = {}) {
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

export function spawnPickup(world, effect = null) {
  const effects = Object.keys(PICKUP.effects);
  const chosen = effect ?? effects[Math.floor(world.random() * effects.length)];
  const spot = findSafeSpot(world, 120);
  return world.spawn(new Pickup({ x: spot.x, y: spot.y, effect: chosen }));
}

/** Game rules that are not physics: keeps asteroids coming and drops pickups. */
export function createDirector() {
  let asteroidTimer = DIRECTOR.asteroidEvery;
  let pickupTimer = 5;
  let spawned = 0;
  return {
    update(world, dt) {
      asteroidTimer -= dt;
      pickupTimer -= dt;
      let rock = 0;
      for (const a of world.ofKind("asteroid")) rock += ROCK_WEIGHT[a.size];
      if (asteroidTimer <= 0 && rock + ROCK_WEIGHT.large <= DIRECTOR.rockBudget) {
        spawned += 1;
        spawnAsteroid(world, { hunter: spawned % DIRECTOR.hunterEvery === 0 });
        asteroidTimer = DIRECTOR.asteroidEvery;
      }
      if (pickupTimer <= 0) {
        if (world.count("pickup") < DIRECTOR.maxPickups) spawnPickup(world);
        pickupTimer = DIRECTOR.pickupEvery;
      }
    },
  };
}

/**
 * A new match: you, a bot, five asteroids (one of them hunts ships), a director.
 * `sandbox` is Lab 1's empty arena with one ship in the centre (used by the Lab 1 experiments).
 */
export function createGame({ seed = 2026, sandbox = false } = {}) {
  const world = new World({ seed });
  addPlayer(world, { id: "p1", name: "You" });
  if (sandbox) {
    spawnShipFor(world, "p1", { x: world.width / 2, y: world.height / 2, angle: -Math.PI / 2 });
    return world;
  }
  addPlayer(world, { id: "bot", name: "Bot", bot: true });
  spawnShipFor(world, "p1", { x: world.width * 0.3, y: world.height / 2, angle: -Math.PI / 2 });
  spawnShipFor(world, "bot", { x: world.width * 0.7, y: world.height / 2, angle: Math.PI });
  for (let i = 0; i < 5; i++) spawnAsteroid(world, { hunter: i === 4 });
  world.director = createDirector();
  return world;
}
