import { assertNever, type PlayerId, type Seq, type Slot, type Tick } from "../ids.ts";
import type { EntityState, PlayerState, ProtocolEvent, Snapshot } from "../protocol/protocol.ts";
import type { GameEvent } from "../sim/events.ts";
import { normalizeAngle } from "../sim/ship.ts";
import type { World } from "../sim/world.ts";

/**
 * The snapshot message: the authoritative state of one tick as plain data, the same object whichever
 * codec carries it. Player ids (strings) become small slots (0–7), which fit in a byte. Its type is
 * inferred from the zod schema in protocol/protocol.ts (EntityState is a union on `kind`).
 *
 * Explosions are not sent: they are particles, pure decoration; the client makes its own from
 * "exploded" events.
 */
export function buildSnapshot(
  world: World,
  {
    tick,
    ack,
    slots,
    events = [],
  }: {
    tick: Tick;
    ack: Seq;
    slots: ReadonlyMap<PlayerId, Slot>;
    events?: readonly ProtocolEvent[];
  },
): Snapshot {
  const slotOf = (playerId: PlayerId | null): Slot | null =>
    playerId == null ? null : (slots.get(playerId) ?? null);
  const players: PlayerState[] = [];
  for (const [id, slot] of slots) {
    const p = world.players.get(id);
    if (p)
      players.push({
        slot,
        shipId: p.shipId,
        score: p.score,
        kills: p.kills,
        deaths: p.deaths,
      });
  }
  const entities: EntityState[] = [];
  for (const e of world) {
    if (!e.alive) continue;
    const base = { id: e.id, x: e.pos.x, y: e.pos.y, angle: normalizeAngle(e.angle) };
    switch (e.kind) {
      case "ship":
        entities.push({
          ...base,
          kind: e.kind,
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
        break;
      case "bullet":
        entities.push({
          ...base,
          kind: e.kind,
          vx: e.vel.x,
          vy: e.vel.y,
          owner: slotOf(e.ownerId),
          homing: e.homing != null,
          seq16: e.seq & 0xffff,
        });
        break;
      case "asteroid":
        entities.push({
          ...base,
          kind: e.kind,
          size: e.size,
          shape: e.shape,
          hunter: e.homing != null,
        });
        break;
      case "pickup":
        entities.push({ ...base, kind: e.kind, effect: e.pickup.effect, ttl: e.ttl });
        break;
      case "explosion":
        break; // decoration: the client makes its own
      default:
        assertNever(e, "entity kind");
    }
  }
  return { type: "snapshot", tick, ack, players, entities, events };
}

/** A simulation event as a protocol event (players as slots). Every event type is sent. */
export function toProtocolEvent(
  e: GameEvent,
  tick: Tick,
  slotOf: (id: PlayerId | null) => Slot | null,
): ProtocolEvent {
  const at = { tick, x: e.x, y: e.y };
  switch (e.type) {
    case "fired":
      return { ...at, type: "fired", slot: slotOf(e.playerId), homing: e.homing };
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
      return assertNever(e, "game event");
  }
}
