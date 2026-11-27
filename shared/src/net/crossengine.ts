import { mulberry32 } from "../sim/random.ts";
import { type Body, integrate, SHIP } from "../sim/ship.ts";
import { Vector2 } from "../sim/vector.ts";
import { fnv1a, worldHash } from "./hash.ts";
import { PLAYER_A, runScriptedMatch, scriptedInputs } from "./scripted.ts";

/**
 * Lab 5 determinism, the part that needs two JavaScript engines: everything here runs unchanged in
 * Node and in a browser, and returns plain data to compare.
 */

/**
 * The ship physics alone: `steps` steps of integrate() with the scripted inputs of player "a", no
 * wrapping (so a difference is not hidden by the modulo). Returns the hash and the final numbers.
 */
export function integrateRun(steps = 1000): { hash: string; state: number[] } {
  let body: Body = { pos: new Vector2(800, 450), vel: new Vector2(0, 0), angle: 0 };
  for (let t = 1; t <= steps; t++) {
    const input = scriptedInputs(t).get(PLAYER_A);
    if (input) body = integrate(body, input, 1 / 30, SHIP);
  }
  const state = [body.pos.x, body.pos.y, body.vel.x, body.vel.y, body.angle];
  return { hash: fnv1a(JSON.stringify(state)), state };
}

/** The whole world after n ticks, and the hash of every tick (to find the first disagreement). */
export function worldHashes(ticks = 1000): { final: string; perTick: string[] } {
  const perTick: string[] = [];
  const world = runScriptedMatch({ ticks, step: (w) => perTick.push(worldHash(w)) });
  return { final: worldHash(world), perTick };
}

type Args = readonly [number, number];

/** Math functions on 20 000 seeded arguments each: the results, fingerprinted per function. */
export function mathFingerprints(n = 20_000): Record<string, number[]> {
  const rand = mulberry32(42);
  const args = Array.from({ length: n }, (): Args => [(rand() - 0.5) * 20, (rand() - 0.5) * 20]);
  const fns: Record<string, (args: Args) => number> = {
    sin: ([a]) => Math.sin(a),
    cos: ([a]) => Math.cos(a),
    atan2: ([a, b]) => Math.atan2(a, b),
    hypot: ([a, b]) => Math.hypot(a, b),
    sqrt: ([a]) => Math.sqrt(Math.abs(a)),
    exp: ([a]) => Math.exp(a / 4),
    pow: ([a, b]) => Math.abs(a) ** (b / 10),
  };
  const out: Record<string, number[]> = {};
  for (const [name, fn] of Object.entries(fns)) out[name] = args.map(fn);
  return out;
}
