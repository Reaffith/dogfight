import { torusDelta } from "./arena.js";
import { Explosion } from "./explosion.js";
import { range } from "./random.js";
import { Ship } from "./ship.js";

export const RESPAWN_DELAY = 2; // s
export const KILL_SCORE = 200;

/** A player outlives their ships: score and stats stay here, the ship entity comes and goes. */
export function addPlayer(world, { id, name, bot = false }) {
  const player = { id, name, bot, score: 0, kills: 0, deaths: 0, shipId: null };
  world.players.set(id, player);
  return player;
}

/** The player leaves the match: their ship disappears with them (no explosion, no score). */
export function removePlayer(world, id) {
  const player = world.players.get(id);
  if (!player) return;
  if (player.shipId != null) world.despawn(player.shipId);
  player.shipId = null;
  player.left = true; // a pending respawn timer checks this
  world.players.delete(id);
}

/** Distance from `pos` to the nearest collidable surface (negative if inside something). */
function clearance(world, pos) {
  let best = Number.POSITIVE_INFINITY;
  for (const e of world) {
    if (!e.alive || !e.collides) continue;
    best = Math.min(best, torusDelta(pos, e.pos, world).length() - e.radius);
  }
  return best;
}

/** A random point at least `min` px from everything collidable, or the roomiest of `tries` candidates. */
export function findSafeSpot(world, min = 160, tries = 40) {
  let best = null;
  let bestClear = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < tries; i++) {
    const pos = {
      x: range(world.random, 40, world.width - 40),
      y: range(world.random, 40, world.height - 40),
    };
    const c = clearance(world, pos);
    if (c >= min) return pos;
    if (c > bestClear) {
      best = pos;
      bestClear = c;
    }
  }
  return best;
}

export function spawnShipFor(world, playerId, at = null) {
  const player = world.players.get(playerId);
  const spot = at ?? findSafeSpot(world, 180);
  const angle = at?.angle ?? range(world.random, -Math.PI, Math.PI);
  const ship = world.spawn(new Ship({ x: spot.x, y: spot.y, angle, playerId }));
  player.shipId = ship.id;
  return ship;
}

/** The ship is destroyed: explosion, score, and a respawn 2 s of game time later. */
export function killShip(world, ship, killerId = null) {
  ship.destroy();
  const victim = world.players.get(ship.playerId);
  const killer =
    killerId != null && killerId !== ship.playerId ? world.players.get(killerId) : null;
  world.spawn(
    new Explosion({
      x: ship.pos.x,
      y: ship.pos.y,
      vx: ship.vel.x,
      vy: ship.vel.y,
      count: 48,
      random: world.random,
    }),
  );
  if (victim) {
    victim.deaths += 1;
    victim.shipId = null;
    // An arrow, not `world.after(RESPAWN_DELAY, respawn)` with a method: the timer calls fn(world),
    // so a detached method would get the wrong `this` / arguments. Same family of bugs as ship.fire.
    world.after(RESPAWN_DELAY, () => {
      if (!victim.left) spawnShipFor(world, victim.id);
    });
  }
  world.emit("exploded", { kind: "ship", x: ship.pos.x, y: ship.pos.y, playerId: ship.playerId });
  if (killer) {
    killer.score += KILL_SCORE;
    killer.kills += 1;
    world.emit("score", { player: killer.id, delta: KILL_SCORE, x: ship.pos.x, y: ship.pos.y });
  }
  world.emit("kill", {
    victim: victim?.id ?? null,
    killer: killer?.id ?? null,
    x: ship.pos.x,
    y: ship.pos.y,
  });
}
