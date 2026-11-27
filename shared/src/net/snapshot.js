import { normalizeAngle } from "../sim/ship.js";

/**
 * The snapshot message: the authoritative state of one tick as plain data, the same object whichever
 * codec carries it. Player ids (strings) become small slots (0–7), which fit in a byte.
 *
 * {
 *   type: "snapshot", tick, ack,                  // ack: last input seq applied for the receiver
 *   players: [{ slot, shipId, score, kills, deaths }],
 *   entities: [
 *     { id, kind: "ship", x, y, angle, vx, vy, slot, hp, thrust, invulnerable, cooldown,
 *       shield, rapid, homing },                  // effect fields: seconds left, 0 = inactive
 *     { id, kind: "bullet", x, y, angle, vx, vy, owner, homing, seq },
 *     { id, kind: "asteroid", x, y, angle, size, shape, hunter },
 *     { id, kind: "pickup", x, y, angle, effect, ttl },
 *   ],
 *   events: [{ tick, type, ... }]                  // see toProtocolEvent
 * }
 *
 * Explosions are not sent: they are particles, pure decoration; the client makes its own from
 * "exploded" events.
 */
export function buildSnapshot(world, { tick, ack = 0, slots, events = [] }) {
  const slotOf = (playerId) => (playerId == null ? null : (slots.get(playerId) ?? null));
  const players = [];
  for (const [id, slot] of slots) {
    const p = world.players.get(id);
    if (p)
      players.push({
        slot,
        shipId: p.shipId ?? 0,
        score: p.score,
        kills: p.kills,
        deaths: p.deaths,
      });
  }
  const entities = [];
  for (const e of world) {
    if (!e.alive) continue;
    const base = { id: e.id, kind: e.kind, x: e.pos.x, y: e.pos.y, angle: normalizeAngle(e.angle) };
    if (e.kind === "ship") {
      entities.push({
        ...base,
        vx: e.vel.x,
        vy: e.vel.y,
        slot: slotOf(e.playerId),
        hp: e.hp,
        thrust: e.thrust,
        invulnerable: e.invulnerable > 0,
        cooldown: e.cooldown,
        shield: e.effects.get("shield") ?? 0,
        rapid: e.effects.get("rapid") ?? 0,
        homing: e.effects.get("homing") ?? 0,
      });
    } else if (e.kind === "bullet") {
      entities.push({
        ...base,
        vx: e.vel.x,
        vy: e.vel.y,
        owner: slotOf(e.ownerId),
        homing: e.homing != null,
        seq: e.seq,
      });
    } else if (e.kind === "asteroid") {
      entities.push({ ...base, size: e.size, shape: e.shape, hunter: e.homing != null });
    } else if (e.kind === "pickup") {
      entities.push({ ...base, effect: e.pickup.effect, ttl: e.ttl });
    }
  }
  return { type: "snapshot", tick, ack, players, entities, events };
}

/** A simulation event (World.emit) as a protocol event, or null for events the client doesn't need. */
export function toProtocolEvent(e, tick, slotOf) {
  const at = { tick, x: e.x, y: e.y };
  switch (e.type) {
    case "fired":
      return { ...at, type: "fired", slot: slotOf(e.playerId), homing: Boolean(e.homing) };
    case "hit":
      return { ...at, type: "hit", target: e.target };
    case "exploded":
      return e.kind === "ship"
        ? { ...at, type: "exploded", what: "ship", slot: slotOf(e.playerId) }
        : { ...at, type: "exploded", what: "asteroid", size: e.size };
    case "kill":
      return { ...at, type: "kill", victim: slotOf(e.victim), killer: slotOf(e.killer) };
    case "score":
      return { ...at, type: "score", slot: slotOf(e.player), delta: e.delta };
    case "pickup":
      return { ...at, type: "pickup", slot: slotOf(e.player), effect: e.effect };
    default:
      return null;
  }
}
