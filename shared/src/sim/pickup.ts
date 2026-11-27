import { Entity } from "./entity.ts";

export const EFFECT_NAMES = ["shield", "rapid", "homing"] as const;
export type EffectName = (typeof EFFECT_NAMES)[number];

/** The pickup component: plain data, collected by a ship on contact (sim/rules.ts). */
export interface PickupComponent {
  readonly effect: EffectName;
  /** Seconds the effect lasts. */
  readonly duration: number;
}

export const PICKUP: Readonly<{
  radius: number;
  lifetime: number;
  effects: Readonly<Record<EffectName, number>>;
}> = Object.freeze({
  radius: 14,
  lifetime: 14, // s on the field before it disappears
  effects: Object.freeze({ shield: 6, rapid: 6, homing: 8 }), // effect -> seconds it lasts
});

/**
 * A bonus: stationary, collidable, not a ship. What it does is not in the class — it is the
 * `pickup` component, plain data { effect, duration }. Any entity carrying that component is
 * collected by a ship on contact (sim/rules.ts), whatever its class.
 */
export class Pickup extends Entity {
  readonly kind = "pickup";
  ttl: number;
  override pickup: PickupComponent;

  constructor({ x, y, effect }: { x: number; y: number; effect: EffectName }) {
    super({ x, y, radius: PICKUP.radius });
    this.pickup = { effect, duration: PICKUP.effects[effect] };
    this.ttl = PICKUP.lifetime;
  }

  override update(dt: number): void {
    // stationary: no super.update()
    this.ttl -= dt;
    if (this.ttl <= 0) this.destroy();
  }
}
