import type { ListenOptions } from "@dogfight/shared/bus.ts";
import type { EntityId } from "@dogfight/shared/ids.ts";
import type { ArenaSize } from "@dogfight/shared/sim/arena.ts";
import type { AsteroidSize } from "@dogfight/shared/sim/asteroid.ts";
import type { GameEvents } from "@dogfight/shared/sim/events.ts";
import type { ExplosionTint, Particle } from "@dogfight/shared/sim/explosion.ts";
import type { EffectName } from "@dogfight/shared/sim/pickup.ts";
import type { Vec2 } from "@dogfight/shared/sim/vector.ts";

/**
 * What the renderer, the HUD and the sound system need from "a world" (Lab 6). Structural types:
 * the simulation's World and the client's NetGame both satisfy them without implementing them —
 * World yields Ship/Bullet/… class instances, NetGame yields plain objects built from snapshots,
 * and the renderer can't tell the difference (it never could; now the compiler checks it).
 */
interface RenderBase {
  readonly id?: EntityId | undefined;
  readonly alive: boolean;
  readonly pos: Vec2;
  readonly prevPos: Vec2;
  readonly angle: number;
  readonly prevAngle: number;
  readonly radius: number;
}

export interface RenderShip extends RenderBase {
  readonly kind: "ship";
  /** Colour key: "p1" is you (blue), anything else is them (orange). */
  readonly playerId: string | null;
  readonly thrust: boolean;
  readonly invulnerable: number;
  readonly hp: number;
  readonly effects: ReadonlyMap<EffectName, number>;
}
export interface RenderBullet extends RenderBase {
  readonly kind: "bullet";
  /** Only its truthiness is read: a Homing component or `true` from a snapshot. */
  readonly homing: object | boolean | null;
  readonly ownerId: string | null;
}
export interface RenderAsteroid extends RenderBase {
  readonly kind: "asteroid";
  readonly size: AsteroidSize;
  readonly shape: number;
  readonly homing: object | boolean | null;
}
export interface RenderPickup extends RenderBase {
  readonly kind: "pickup";
  readonly pickup: { readonly effect: EffectName };
  readonly ttl: number;
}
export interface RenderExplosion extends RenderBase {
  readonly kind: "explosion";
  readonly particles: readonly Particle[];
  readonly duration: number;
  readonly tint: ExplosionTint;
}
export type RenderEntity =
  | RenderShip
  | RenderBullet
  | RenderAsteroid
  | RenderPickup
  | RenderExplosion;

export interface PlayerView {
  /** Colour key ("p1" / "bot"). */
  readonly id: string;
  readonly name: string;
  readonly score: number;
  readonly kills: number;
  readonly deaths: number;
  readonly shipId: EntityId | null;
}

/** Something to draw: entities and the arena's size. */
export interface Drawable extends ArenaSize, Iterable<RenderEntity> {
  readonly size: number;
  get(id: EntityId | null | undefined): RenderEntity | undefined;
  /** The renderer's loop: a callback per entity, no iterator objects (Lab 7). */
  forEachEntity(fn: (e: RenderEntity) => void): void;
}

/**
 * A world as the client's systems see it. `P` is how its events name a player: PlayerId offline
 * (World), Slot in a server room (NetGame).
 */
export interface WorldView<P> extends Drawable {
  readonly time: number;
  readonly players: ReadonlyMap<P, PlayerView>;
  on<K extends keyof GameEvents<P>>(
    name: K,
    fn: (event: GameEvents<P>[K]) => void,
    options?: ListenOptions,
  ): () => void;
}
