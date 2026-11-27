import { asPlayerId, type PlayerId } from "@dogfight/shared/ids.ts";
import { torusDelta } from "@dogfight/shared/sim/arena.ts";
import { botControls } from "@dogfight/shared/sim/bot.ts";
import { type Controls, IDLE, type Turn, toTurn } from "@dogfight/shared/sim/controls.ts";
import { mulberry32, type Random } from "@dogfight/shared/sim/random.ts";
import type { World } from "@dogfight/shared/sim/world.ts";

/**
 * Anything that produces one Controls per tick for a player. A human's inputs arrive over the
 * network; a bot computes its own — and both reach the match through `receiveInputs`, the same
 * door, so the simulation (and the snapshot, and the other clients) can't tell them apart.
 */
export interface PlayerInput {
  readonly id: PlayerId;
  readonly name: string;
  next(world: World): Controls;
}

const NAMES = ["Ace", "Blip", "Comet", "Dart", "Echo", "Flak", "Gizmo", "Hex"];

/**
 * A server-side AI player (Lab 7). Chases: the shared `botControls` (nearest enemy ship, else the
 * nearest rock; fires when roughly aligned). Evades: when hurt and something is close, it turns
 * away and runs. A little seeded noise in the turn keeps eight bots from flying in formation.
 */
export class Bot implements PlayerInput {
  readonly id: PlayerId;
  readonly name: string;
  #random: Random;
  #wobble: Turn = 0;

  constructor(n: number, seed = 1) {
    this.id = asPlayerId(`bot-${n}`);
    this.name = `${NAMES[n % NAMES.length] ?? "Bot"} [bot]`;
    this.#random = mulberry32(seed * 7919 + n);
  }

  next(world: World): Controls {
    const player = world.players.get(this.id);
    const ship = world.get(player?.shipId);
    if (ship?.kind !== "ship" || !ship.alive) return IDLE;
    if (this.#random() < 0.03) this.#wobble = toTurn(this.#random() * 3 - 1.5);

    if (ship.hp < 40) {
      let threat: { x: number; y: number; d: number } | null = null;
      for (const e of world.ofKind("ship")) {
        if (e === ship) continue;
        const d = torusDelta(ship.pos, e.pos, world).length();
        if (d < 260 && (!threat || d < threat.d)) threat = { x: e.pos.x, y: e.pos.y, d };
      }
      if (threat) {
        const away = torusDelta(threat, ship.pos, world).angle();
        const diff = Math.atan2(Math.sin(away - ship.angle), Math.cos(away - ship.angle));
        return { turn: toTurn(diff), thrust: Math.abs(diff) < 1, brake: false, fire: false };
      }
    }
    const chase = botControls(world, this.id);
    return chase.turn === 0 && this.#wobble !== 0 && !chase.fire
      ? { ...chase, turn: this.#wobble }
      : chase;
  }
}
