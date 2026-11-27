import type { PlayerId } from "../ids.ts";
import { torusDelta } from "./arena.ts";
import { type Controls, IDLE, toTurn } from "./controls.ts";
import type { AnyEntity, World } from "./world.ts";

/**
 * A simple opponent: hunts the nearest enemy ship (or, if none is close, the nearest asteroid),
 * turns towards it, keeps its distance and fires when roughly aligned. It aims at where the target
 * is, not where it will be, so a moving target is hard for it to hit. Deterministic: no randomness.
 * Produces the same controls object a keyboard does.
 */
export function botControls(world: World, playerId: PlayerId): Controls {
  const player = world.players.get(playerId);
  const ship = player ? world.get(player.shipId) : undefined;
  if (ship?.kind !== "ship" || !ship.alive) return IDLE;

  let target: AnyEntity | null = null;
  let best = Number.POSITIVE_INFINITY;
  for (const e of world) {
    if (!e.alive) continue;
    const isEnemy = e.kind === "ship" && e.playerId !== playerId;
    if (!isEnemy && e.kind !== "asteroid") continue;
    // enemies count as closer: the bot prefers a duel to rock-mining
    const d = torusDelta(ship.pos, e.pos, world).length() * (isEnemy ? 0.5 : 1);
    if (d < best) {
      best = d;
      target = e;
    }
  }
  if (!target) return IDLE;

  const delta = torusDelta(ship.pos, target.pos, world);
  const dist = delta.length();
  const diff = Math.atan2(
    Math.sin(delta.angle() - ship.angle),
    Math.cos(delta.angle() - ship.angle),
  );
  const safe = target.radius + 140;
  return {
    turn: Math.abs(diff) < 0.04 ? 0 : toTurn(diff),
    thrust: Math.abs(diff) < 0.6 && dist > safe + 120,
    brake: dist < safe,
    fire: Math.abs(diff) < 0.12 && dist < 520,
  };
}
