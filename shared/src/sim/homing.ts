import type { EntityId, PlayerId } from "../ids.ts";
import { torusDelta } from "./arena.ts";
import type { EntityKind } from "./entity.ts";
import type { AnyEntity, World } from "./world.ts";

/**
 * Homing as a component: plain data attached to any entity (`e.homing = homing({...})`) and a system
 * that steers every entity carrying it. A homing bullet and a hunting asteroid share this code
 * without sharing a base class — the case a class hierarchy cannot express (see the README).
 *
 * The component is serialisable data (Lab 5 sends a flag for it over the network).
 */
export interface Homing {
  readonly targets: readonly EntityKind[];
  readonly turnRate: number;
  readonly range: number;
  readonly ignorePlayer: PlayerId | null;
  targetId: EntityId | null;
}

export function homing({
  targets = ["ship"],
  turnRate = 2,
  range = 500,
  ignorePlayer = null,
}: Partial<Omit<Homing, "targetId">> = {}): Homing {
  return { targets, turnRate, range, ignorePlayer, targetId: null };
}

function isCandidate(h: Homing, self: AnyEntity, e: AnyEntity): boolean {
  if (e === self || !e.alive || !h.targets.includes(e.kind)) return false;
  if (h.ignorePlayer != null && e.kind === "ship" && e.playerId === h.ignorePlayer) return false;
  return true;
}

function nearestTarget(world: World, self: AnyEntity, h: Homing): AnyEntity | null {
  const nearest: { e: AnyEntity | null; d2: number } = { e: null, d2: h.range * h.range };
  world.forEachEntity((e) => {
    if (!isCandidate(h, self, e)) return;
    const d2 = torusDelta(self.pos, e.pos, world).lengthSq();
    if (d2 < nearest.d2) {
      nearest.e = e;
      nearest.d2 = d2;
    }
  });
  return nearest.e;
}

/** Turns the velocity of every homing entity towards its target by at most turnRate·dt; speed is kept. */
export function homingSystem(world: World, dt: number): void {
  world.forEachEntity((e) => steer(world, e, dt));
}

function steer(world: World, e: AnyEntity, dt: number): void {
  const h = e.homing;
  if (!h || !e.alive) return;
  let target = h.targetId != null ? world.get(h.targetId) : null;
  if (
    !target ||
    !isCandidate(h, e, target) ||
    torusDelta(e.pos, target.pos, world).length() > h.range
  ) {
    target = nearestTarget(world, e, h);
    h.targetId = target ? target.id : null;
  }
  if (!target || e.vel.lengthSq() === 0) return;
  const desired = torusDelta(e.pos, target.pos, world).angle();
  const current = e.vel.angle();
  const diff = Math.atan2(Math.sin(desired - current), Math.cos(desired - current));
  const maxTurn = h.turnRate * dt;
  e.vel = e.vel.rotate(Math.max(-maxTurn, Math.min(maxTurn, diff)));
}
