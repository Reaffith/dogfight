import type { PlayerId } from "../ids.ts";
import { torusDelta } from "./arena.ts";
import { Explosion } from "./explosion.ts";
import { range } from "./random.ts";
import { Ship } from "./ship.ts";
import type { PlayerRecord, World } from "./world.ts";

/** A point in the arena, maybe with a heading (where to spawn). */
export interface Spot {
  readonly x: number;
  readonly y: number;
  readonly angle?: number | undefined;
}

export const RESPAWN_DELAY = 2; // s
export const KILL_SCORE = 200;

/** A player outlives their ships: score and stats stay here, the ship entity comes and goes. */
export function addPlayer(
  world: World,
  { id, name, bot = false }: { id: PlayerId; name: string; bot?: boolean },
): PlayerRecord {
  // `left` is declared up front: adding it later (as removePlayer did before Lab 6) changed the
  // object's shape, and TypeScript refused the assignment to a property the type didn't have
  const player: PlayerRecord = {
    id,
    name,
    bot,
    score: 0,
    kills: 0,
    deaths: 0,
    shipId: null,
    left: false,
  };
  world.players.set(id, player);
  return player;
}

/** The player leaves the match: their ship disappears with them (no explosion, no score). */
export function removePlayer(world: World, id: PlayerId): void {
  const player = world.players.get(id);
  if (!player) return;
  if (player.shipId != null) world.despawn(player.shipId);
  player.shipId = null;
  player.left = true; // a pending respawn timer checks this
  world.players.delete(id);
}

/** Distance from `pos` to the nearest collidable surface (negative if inside something). */
function clearance(world: World, pos: Spot): number {
  let best = Number.POSITIVE_INFINITY;
  for (const e of world) {
    if (!e.alive || !e.collides) continue;
    best = Math.min(best, torusDelta(pos, e.pos, world).length() - e.radius);
  }
  return best;
}

/** A random point at least `min` px from everything collidable, or the roomiest of `tries` candidates. */
export function findSafeSpot(world: World, min = 160, tries = 40): Spot {
  // starts at the centre: with tries = 0 the function used to return null, which every caller
  // dereferenced (TypeScript: "'spot' is possibly 'null'")
  let best: Spot = { x: world.width / 2, y: world.height / 2 };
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

export function spawnShipFor(world: World, playerId: PlayerId, at: Spot | null = null): Ship {
  const player = world.players.get(playerId);
  if (!player) throw new Error(`spawnShipFor: no player ${playerId}`);
  const spot = at ?? findSafeSpot(world, 180);
  const angle = at?.angle ?? range(world.random, -Math.PI, Math.PI);
  const ship = world.spawn(new Ship({ x: spot.x, y: spot.y, angle, playerId }));
  player.shipId = ship.id;
  return ship;
}

/** The ship is destroyed: explosion, score, and a respawn 2 s of game time later. */
export function killShip(world: World, ship: Ship, killerId: PlayerId | null = null): void {
  ship.destroy();
  const victim = ship.playerId != null ? world.players.get(ship.playerId) : undefined;
  const killer =
    killerId != null && killerId !== ship.playerId ? world.players.get(killerId) : undefined;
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
  world.record({
    type: "exploded",
    kind: "ship",
    x: ship.pos.x,
    y: ship.pos.y,
    playerId: ship.playerId,
  });
  if (killer) {
    killer.score += KILL_SCORE;
    killer.kills += 1;
    world.record({
      type: "score",
      player: killer.id,
      delta: KILL_SCORE,
      x: ship.pos.x,
      y: ship.pos.y,
    });
  }
  world.record({
    type: "kill",
    victim: victim?.id ?? null,
    killer: killer?.id ?? null,
    x: ship.pos.x,
    y: ship.pos.y,
  });
}
