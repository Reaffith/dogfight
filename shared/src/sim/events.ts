import type { PlayerId } from "../ids.ts";
import type { AsteroidSize } from "./asteroid.ts";
import type { EffectName } from "./pickup.ts";

interface At {
  readonly x: number;
  readonly y: number;
}

/**
 * What each simulation event carries, by name. `P` is how an event names a player: PlayerId in the
 * simulation, a Slot on a client of a server match (client/src/net/net-game.ts) — the HUD and the
 * sound system are generic over it.
 */
export type GameEventData<P = PlayerId> = {
  fired: At & { readonly playerId: P | null; readonly homing: boolean };
  hit: At & { readonly target: "ship" | "asteroid" };
  exploded: At &
    (
      | { readonly kind: "ship"; readonly playerId: P | null }
      | { readonly kind: "asteroid"; readonly size: AsteroidSize }
    );
  kill: At & { readonly victim: P | null; readonly killer: P | null };
  score: At & { readonly player: P | null; readonly delta: number };
  pickup: At & { readonly player: P | null; readonly effect: EffectName };
};

/**
 * The events as the bus carries them: each payload plus its own name and the time it happened.
 * A mapped type over the table above, so adding an event in one place adds it everywhere.
 */
export type GameEvents<P = PlayerId> = {
  [K in keyof GameEventData<P>]: GameEventData<P>[K] & { readonly type: K; readonly time: number };
};

/** Any one event: a union discriminated by `type`. */
export type GameEvent<P = PlayerId> = GameEvents<P>[keyof GameEvents<P>];

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An event before it is stamped with the time: what World.record() takes. */
export type GameEventInput<P = PlayerId> = DistributiveOmit<GameEvent<P>, "time">;
