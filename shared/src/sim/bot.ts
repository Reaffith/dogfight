import type { PlayerId } from "../ids.ts";
import { torusDelta, wrapDelta } from "./arena.ts";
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

  // a holder object, not two `let`s: the compiler doesn't follow assignments made inside a callback
  const nearest: { target: AnyEntity | null; d: number } = {
    target: null,
    d: Number.POSITIVE_INFINITY,
  };
  world.forEachEntity((e) => {
    if (!e.alive) return;
    const isEnemy = e.kind === "ship" && e.playerId !== playerId;
    if (!isEnemy && e.kind !== "asteroid") return;
    // enemies count as closer: the bot prefers a duel to rock-mining. The distance is computed
    // without a Vector2 (Lab 7: torusDelta(...).length() per entity per bot per step was 5 % of
    // the offline game's allocations); the numbers are the same, bit for bit.
    const dx = wrapDelta(e.pos.x - ship.pos.x, world.width);
    const dy = wrapDelta(e.pos.y - ship.pos.y, world.height);
    const d = Math.hypot(dx, dy) * (isEnemy ? 0.5 : 1);
    if (d < nearest.d) {
      nearest.d = d;
      nearest.target = e;
    }
  });
  const found = nearest.target;
  if (!found) return IDLE;

  const delta = torusDelta(ship.pos, found.pos, world);
  const dist = delta.length();
  const diff = Math.atan2(
    Math.sin(delta.angle() - ship.angle),
    Math.cos(delta.angle() - ship.angle),
  );
  const safe = found.radius + 140;
  return {
    turn: Math.abs(diff) < 0.04 ? 0 : toTurn(diff),
    thrust: Math.abs(diff) < 0.6 && dist > safe + 120,
    brake: dist < safe,
    fire: Math.abs(diff) < 0.12 && dist < 520,
  };
}
