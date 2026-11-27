import type { Seq } from "../ids.ts";

/** -1 left, 0 straight, 1 right: the only values a turn can have (and the only ones the wire accepts). */
export type Turn = -1 | 0 | 1;

/** What a player can ask a ship to do in one step. Plain data: easy to record, replay and send. */
export interface Controls {
  readonly turn: Turn;
  readonly thrust: boolean;
  readonly brake: boolean;
  readonly fire: boolean;
  /** The input that produced these controls (server matches only): bullets carry it. */
  readonly seq?: Seq;
}

export const IDLE: Controls = Object.freeze({ turn: 0, thrust: false, brake: false, fire: false });

/**
 * "No input arrived for this tick" (Lab 5 server): the ship is not stepped at all — no drag, no
 * timers — so the server's ship is always the result of applying the client's inputs in order, each
 * exactly once, which is what the client predicted. Not the same as IDLE, which is a real step.
 */
export const HOLD = Object.freeze({ hold: true });
export type Hold = typeof HOLD;

/** What World.step accepts per player. */
export type StepInput = Controls | Hold;

export function isHold(input: StepInput): input is Hold {
  return input === HOLD;
}

/** Any number → a Turn by its sign (bots and keyboards compute a difference). */
export function toTurn(n: number): Turn {
  return n > 0 ? 1 : n < 0 ? -1 : 0;
}
