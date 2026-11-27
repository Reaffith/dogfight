/**
 * Lab 1, M4: "break it on purpose, then measure". Every experiment is off by default and is switched
 * on from the URL, so the normal build has none of them and each run can be repeated:
 *
 *   ?jank=100            busy-wait 100 ms inside render every 60th frame   (experiment 1)
 *   ?scheduler=interval  setInterval(frame, 16) instead of rAF             (experiment 2)
 *   ?timestep=variable   simulate(dt) once per frame, no accumulator       (experiment 3)
 *   ?probe               expose window.__dogfight for automated measurements
 *   ?sandbox             Lab 1 arena: one ship in the centre, no asteroids, no bot
 *   ?thisbug             Lab 2: wire ship.fire to keydown the naive way and show the TypeError
 *   ?seed=N              world seed (default 2026)
 *   ?autostart           skip the lobby and play the Classic arena (Lab 3)
 *   ?fault=404|timeout|abort|badjson|flaky   Lab 3 failure gallery (dev/preview server only)
 *   ?latency=MS          delay every asset by MS (dev/preview server only)
 *   ?sequential          load assets one after another instead of Promise.all (timing comparison)
 *   ?lobbyFault=slow|500 make /api/rooms time out or fail
 * Lab 5 (server rooms only):
 *   ?codec=json          JSON snapshots and inputs instead of the binary format
 *   ?lag=MS&jitter=MS&drop=PCT   the server's latency injector for this connection (also: key L)
 *   ?predict=0 ?reconcile=0 ?interp=0   switch off prediction / reconciliation / interpolation
 *   ?delay=N             interpolation delay in ticks (default 3 = 100 ms; also: keys [ and ])
 *   ?nondet              Math.random() inside the client's integrate: watch the corrections grow
 * Lab 7:
 *   ?bots=N              the offline match with N bots instead of one (profiling, heavy shooting)
 *   ?marks               performance.mark/measure around simulate, render, decode, reconcile
 *   ?worker=decode       decode snapshots in a Web Worker (the M4 experiment; see the README)
 */
import type { CodecName } from "@dogfight/shared/protocol/protocol.ts";
import type { Controls } from "@dogfight/shared/sim/controls.ts";
import type { Vec2 } from "@dogfight/shared/sim/vector.ts";
import type { Scheduler, Timestep } from "../loop.ts";

export interface Flags {
  readonly jankMs: number;
  readonly jankEvery: number;
  readonly scheduler: Scheduler;
  readonly timestep: Timestep;
  readonly probe: boolean;
  readonly sandbox: boolean;
  readonly thisbug: boolean;
  readonly seed: number;
  readonly autostart: boolean;
  readonly fault: string | null;
  readonly latency: number;
  readonly sequential: boolean;
  readonly lobbyFault: string | null;
  readonly codec: CodecName;
  readonly netsim: { readonly lag: number; readonly jitter: number; readonly drop: number };
  readonly predict: boolean;
  readonly reconcile: boolean;
  readonly interp: boolean;
  readonly delay: number;
  readonly nondet: boolean;
  /** Lab 7: offline bots (?bots=8) and User Timing spans (?marks). */
  readonly bots: number;
  readonly marks: boolean;
  /** ?worker=decode: the Web Worker experiment. */
  readonly worker: string | null;
}

export function readFlags(search: string): Flags {
  const q = new URLSearchParams(search);
  return {
    jankMs: Number(q.get("jank")) || 0,
    jankEvery: Number(q.get("jankEvery")) || 60,
    scheduler: q.get("scheduler") === "interval" ? "interval" : "raf",
    timestep: q.get("timestep") === "variable" ? "variable" : "fixed",
    probe: q.has("probe"),
    sandbox: q.has("sandbox"),
    thisbug: q.has("thisbug"),
    seed: Number(q.get("seed")) || 2026,
    autostart: q.has("autostart") || q.has("sandbox"),
    fault: q.get("fault"),
    latency: Number(q.get("latency")) || 0,
    sequential: q.has("sequential"),
    lobbyFault: q.get("lobbyFault"),
    codec: q.get("codec") === "json" ? "json" : "bin",
    netsim: {
      lag: Number(q.get("lag")) || 0,
      jitter: Number(q.get("jitter")) || 0,
      drop: Number(q.get("drop")) || 0,
    },
    predict: q.get("predict") !== "0",
    reconcile: q.get("reconcile") !== "0",
    interp: q.get("interp") !== "0",
    delay: Math.max(0, Number(q.get("delay") ?? 3)),
    nondet: q.has("nondet"),
    bots: Math.min(15, Math.max(1, Number(q.get("bots")) || 1)),
    marks: q.has("marks"),
    worker: q.get("worker"),
  };
}

/** Synchronous block of the main thread: nothing else (input, timers, paint) can run meanwhile. */
export function busyWait(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // spin: run-to-completion means the event loop cannot interrupt this
  }
}

/**
 * Measurement hooks for experiments. Records every frame, the lateness of a 5 ms interval timer
 * (how long tasks wait while the stack is busy) and the ship after 5 s of simulated thrust.
 */
interface ThrustResult {
  steps: number;
  simTime: number;
  x: number;
  y: number;
  speed: number;
  odometer: number;
}
interface ThrustRun {
  steps: number;
  simTime: number;
  odometer: number;
  result: ThrustResult | null;
}
/** What the probe reads from the local ship. */
interface ProbedShip {
  readonly pos: Vec2;
  readonly vel: { length(): number };
}

export interface FrameSample {
  readonly now: number;
  readonly deltaMs: number;
  readonly steps: number;
  readonly workMs: number;
}

export interface Probe {
  /** [now, deltaMs, steps, workMs] per frame — built on read from a preallocated buffer. */
  readonly frames: Array<[number, number, number, number]>;
  /** Forget the frames recorded so far (the profiler starts its window). */
  resetFrames(): void;
  readonly timer: { maxLateMs: number; late: Array<[number, number]> };
  readonly thrust: ThrustRun | null;
  // set by main.ts for the automated measurements (tools/*.js read them through window.__dogfight)
  loadReport: unknown;
  lobby: unknown;
  connection: unknown;
  onFrame(sample: FrameSample): void;
  onStep(dt: number, ship: ProbedShip | undefined, controls: Controls): void;
  startTimerProbe(periodMs?: number): void;
}

const MAX_FRAMES = 50_000;

export function createProbe(): Probe {
  // Lab 7: one Float64Array for the whole session instead of a 4-element array per frame — the
  // probe must not add the garbage (and the long-lived objects) it is there to measure
  const buf = new Float64Array(MAX_FRAMES * 4);
  let count = 0;
  const timer: { maxLateMs: number; late: Array<[number, number]> } = { maxLateMs: 0, late: [] };
  let thrust: ThrustRun | null = null;

  return {
    loadReport: null,
    lobby: null,
    connection: null,
    get frames() {
      const out: Array<[number, number, number, number]> = [];
      for (let i = 0; i < count; i++)
        out.push([buf[i * 4] ?? 0, buf[i * 4 + 1] ?? 0, buf[i * 4 + 2] ?? 0, buf[i * 4 + 3] ?? 0]);
      return out;
    },
    resetFrames() {
      count = 0;
    },
    timer,
    get thrust() {
      return thrust;
    },
    onFrame({ now, deltaMs, steps, workMs }) {
      if (count >= MAX_FRAMES) return;
      buf[count * 4] = now;
      buf[count * 4 + 1] = deltaMs;
      buf[count * 4 + 2] = steps;
      buf[count * 4 + 3] = workMs;
      count += 1;
    },
    onStep(dt, ship, controls) {
      if (!ship) return;
      if (controls.thrust && !thrust) thrust = { steps: 0, simTime: 0, odometer: 0, result: null };
      if (!thrust || thrust.result) return;
      thrust.steps += 1;
      thrust.simTime += dt;
      thrust.odometer += ship.vel.length() * dt;
      if (thrust.simTime >= 5 - 1e-9) {
        thrust.result = {
          steps: thrust.steps,
          simTime: thrust.simTime,
          x: ship.pos.x,
          y: ship.pos.y,
          speed: ship.vel.length(),
          odometer: thrust.odometer,
        };
        console.log("[probe] 5 s of thrust:", JSON.stringify(thrust.result));
      }
    },
    startTimerProbe(periodMs = 5) {
      let expected = performance.now() + periodMs;
      setInterval(() => {
        const now = performance.now();
        const late = now - expected;
        timer.maxLateMs = Math.max(timer.maxLateMs, late);
        if (timer.late.length < 50000) timer.late.push([now, late]);
        expected = now + periodMs;
      }, periodMs);
    },
  };
}
