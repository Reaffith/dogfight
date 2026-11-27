/**
 * Branded number types (Lab 6). `type EntityId = number` is documentation, not safety: any number
 * fits. A brand adds a phantom property that no real number has, so a plain number — or a Tick, or
 * a Seq — is rejected where an EntityId is expected. At runtime it is still just a number: the
 * brand exists only for the compiler and is erased.
 *
 * The only way to get a branded value is through a guard that checks the range. The guards are
 * type predicates (`n is EntityId`), so after the check the compiler narrows `number` to the brand
 * — no `as` cast anywhere.
 */
declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };

/** An entity's id: 1..65535, unique within its world (fits the snapshot's u16). */
export type EntityId = Brand<number, "EntityId">;
/** A step of a match (u32 on the wire). */
export type Tick = Brand<number, "Tick">;
/** A client's input sequence number (u32 on the wire). */
export type Seq = Brand<number, "Seq">;
/** A player's seat in a match, 0..7: small enough for one byte on the wire. */
export type Slot = Brand<number, "Slot">;
/** Who a player is: a socket id on the server, "p1" / "bot" in the offline game. */
export type PlayerId = Brand<string, "PlayerId">;

export const MAX_SLOTS = 8;
const U32_MAX = 0xffff_ffff;

export function isEntityId(n: number): n is EntityId {
  return Number.isInteger(n) && n >= 1 && n <= 0xffff;
}
export function isTick(n: number): n is Tick {
  return Number.isInteger(n) && n >= 0 && n <= U32_MAX;
}
export function isSeq(n: number): n is Seq {
  return Number.isInteger(n) && n >= 0 && n <= U32_MAX;
}
export function isSlot(n: number): n is Slot {
  return Number.isInteger(n) && n >= 0 && n < MAX_SLOTS;
}
export function isPlayerId(s: string): s is PlayerId {
  return s.length > 0 && s.length <= 64;
}

export function asEntityId(n: number): EntityId {
  if (!isEntityId(n)) throw new RangeError(`not an entity id (1..65535): ${n}`);
  return n;
}
export function asTick(n: number): Tick {
  if (!isTick(n)) throw new RangeError(`not a tick (u32): ${n}`);
  return n;
}
export function asSeq(n: number): Seq {
  if (!isSeq(n)) throw new RangeError(`not an input seq (u32): ${n}`);
  return n;
}
export function asSlot(n: number): Slot {
  if (!isSlot(n)) throw new RangeError(`not a slot (0..${MAX_SLOTS - 1}): ${n}`);
  return n;
}
export function asPlayerId(s: string): PlayerId {
  if (!isPlayerId(s)) throw new RangeError(`not a player id: "${s}"`);
  return s;
}

/** For `switch` statements over a union: the default branch receives `never` when every case is handled. */
export function assertNever(value: never, what = "value"): never {
  throw new Error(`unhandled ${what}: ${JSON.stringify(value)}`);
}
