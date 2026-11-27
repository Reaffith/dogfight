/** What a player can ask a ship to do in one step. Plain data: easy to record, replay and (Lab 5) send. */
export const IDLE = Object.freeze({ turn: 0, thrust: false, brake: false, fire: false });

/**
 * "No input arrived for this tick" (Lab 5 server): the ship is not stepped at all — no drag, no
 * timers — so the server's ship is always the result of applying the client's inputs in order, each
 * exactly once, which is what the client predicted. Not the same as IDLE, which is a real step.
 */
export const HOLD = Object.freeze({ hold: true });
