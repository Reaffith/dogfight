import { asPlayerId, asSeq, type PlayerId } from "../ids.ts";
import { ARENAS } from "../sim/arenas.ts";
import type { Controls, Turn } from "../sim/controls.ts";
import { createArena } from "../sim/game.ts";
import { addPlayer, spawnShipFor } from "../sim/players.ts";
import type { World } from "../sim/world.ts";

/**
 * A reproducible match for determinism checks: the Classic arena, two players, and inputs that are a
 * pure function of the tick (turning, thrusting, firing in a fixed pattern). Runs the same in Node
 * and in a browser: nothing here touches a clock or Math.random.
 */
export const PLAYER_A: PlayerId = asPlayerId("a");
export const PLAYER_B: PlayerId = asPlayerId("b");
const TURNS_A: readonly Turn[] = [-1, 0, 1, 0];
const TURNS_B: readonly Turn[] = [1, 1, 0, -1];

export function scriptedInputs(tick: number): Map<PlayerId, Controls> {
  return new Map([
    [
      PLAYER_A,
      {
        turn: TURNS_A[(tick >> 5) & 3] ?? 0,
        thrust: tick % 90 < 60,
        brake: false,
        fire: tick % 7 === 0,
        seq: asSeq(tick),
      },
    ],
    [
      PLAYER_B,
      {
        turn: TURNS_B[(tick >> 4) & 3] ?? 0,
        thrust: tick % 50 < 35,
        brake: tick % 200 > 190,
        fire: tick % 5 === 0,
        seq: asSeq(tick),
      },
    ],
  ]);
}

export interface ScriptedMatchOptions {
  seed?: number;
  ticks?: number;
  /** Called before every step (the experiments hash or perturb the world here). */
  step?: ((world: World, tick: number) => void) | null;
  dt?: number;
}

export function runScriptedMatch({
  seed = 2026,
  ticks = 1000,
  step = null,
  dt = 1 / 30,
}: ScriptedMatchOptions = {}): World {
  const world = createArena({ seed, arena: ARENAS.classic });
  addPlayer(world, { id: PLAYER_A, name: "A" });
  addPlayer(world, { id: PLAYER_B, name: "B" });
  spawnShipFor(world, PLAYER_A);
  spawnShipFor(world, PLAYER_B);
  for (let t = 1; t <= ticks; t++) {
    step?.(world, t);
    world.step(dt, scriptedInputs(t));
  }
  return world;
}
