import { Entity } from "./entity.js";

export const PICKUP = Object.freeze({
  radius: 14,
  lifetime: 14, // s on the field before it disappears
  effects: Object.freeze({ shield: 6, rapid: 6, homing: 8 }), // effect -> seconds it lasts
});

/**
 * A bonus: stationary, collidable, not a ship. What it does is not in the class — it is the
 * `pickup` component, plain data { effect, duration }. Any entity carrying that component is
 * collected by a ship on contact (sim/rules.js), whatever its class.
 */
export class Pickup extends Entity {
  constructor({ x, y, effect }) {
    super({ x, y, radius: PICKUP.radius, kind: "pickup" });
    this.pickup = { effect, duration: PICKUP.effects[effect] };
    this.ttl = PICKUP.lifetime;
  }

  update(dt) {
    // stationary: no super.update()
    this.ttl -= dt;
    if (this.ttl <= 0) this.destroy();
  }
}
