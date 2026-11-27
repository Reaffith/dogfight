/**
 * Fixed-timestep game loop ("Fix Your Timestep!", Glenn Fiedler).
 *
 * The simulation advances in exact `step` increments, so it runs at 1/step Hz on any display.
 * The renderer runs once per frame and receives `alpha` in [0, 1): how far the real time has
 * moved past the last simulated state, used to interpolate between the previous and current state.
 *
 * `scheduler` and `timestep` exist only for the Lab 1 experiments ("interval" and "variable" are the
 * wrong ways, kept here so their failure can be measured). Clock and schedulers are injectable so the
 * loop can be driven by a fake clock in tests.
 */
export type Scheduler = "raf" | "interval";
export type Timestep = "fixed" | "variable";

export interface LoopStats {
  stepsPerSecond: number;
  framesPerSecond: number;
  /** Time between this frame and the previous one. */
  frameMs: number;
  /** Longest frame of the last full 1-second window. */
  frameMsWorst: number;
  /** Time spent inside this frame (simulate + render). */
  workMs: number;
  totalSteps: number;
  totalFrames: number;
  readonly scheduler: Scheduler;
  readonly timestep: Timestep;
}

export interface FrameInfo {
  readonly now: number;
  readonly deltaMs: number;
  readonly steps: number;
  readonly alpha: number;
  readonly workMs: number;
}

/** A timer handle: requestAnimationFrame and (in a browser) setInterval both return a number. */
type Handle = number;

export interface LoopOptions {
  step?: number;
  maxDelta?: number;
  simulate: (dt: number) => void;
  render: (alpha: number) => void;
  onFrame?: (info: FrameInfo) => void;
  scheduler?: Scheduler;
  timestep?: Timestep;
  intervalMs?: number;
  clock?: () => number;
  raf?: (cb: (now: number) => void) => Handle;
  caf?: (handle: Handle) => void;
  setTimer?: (cb: () => void, ms: number) => Handle;
  clearTimer?: (handle: Handle) => void;
}

export interface Loop {
  readonly stats: LoopStats;
  readonly running: boolean;
  start(): void;
  stop(): void;
}

export function createLoop({
  step = 1 / 60,
  maxDelta = 0.25,
  simulate,
  render,
  onFrame,
  scheduler = "raf",
  timestep = "fixed",
  intervalMs = 16,
  clock = () => performance.now(),
  raf = (cb) => requestAnimationFrame(cb),
  caf = (id) => cancelAnimationFrame(id),
  setTimer = (cb, ms) => setInterval(cb, ms),
  clearTimer = (id) => clearInterval(id),
}: LoopOptions): Loop {
  if (typeof simulate !== "function" || typeof render !== "function") {
    throw new TypeError("createLoop: simulate and render must be functions");
  }

  const stats: LoopStats = {
    stepsPerSecond: 0,
    framesPerSecond: 0,
    frameMs: 0, // time between this frame and the previous one
    frameMsWorst: 0, // longest frame of the last full 1-second window
    workMs: 0, // time spent inside this frame (simulate + render)
    totalSteps: 0,
    totalFrames: 0,
    scheduler,
    timestep,
  };

  let running = false;
  let handle: Handle = 0;
  let last = 0;
  let accumulator = 0;
  let windowStart = 0;
  let windowSteps = 0;
  let windowFrames = 0;
  let windowWorst = 0;

  function frame(now: number): void {
    if (!running) return;
    if (scheduler === "raf") handle = raf(frame); // request early: an exception below won't stop the loop

    const workStart = clock();
    const deltaMs = Math.max(0, now - last); // rAF timestamp may be slightly older than start()
    last = now;
    const dt = Math.min(deltaMs / 1000, maxDelta); // clamp: no "spiral of death" after a hitch

    let steps = 0;
    let alpha = 1;
    if (timestep === "variable") {
      if (dt > 0) {
        simulate(dt);
        steps = 1;
      }
    } else {
      accumulator += dt;
      while (accumulator >= step) {
        simulate(step);
        accumulator -= step;
        steps += 1;
      }
      alpha = accumulator / step;
    }

    render(alpha);

    stats.totalSteps += steps;
    stats.totalFrames += 1;
    stats.frameMs = deltaMs;
    stats.workMs = clock() - workStart;
    windowSteps += steps;
    windowFrames += 1;
    windowWorst = Math.max(windowWorst, deltaMs);
    const windowMs = now - windowStart;
    if (windowMs >= 1000) {
      stats.stepsPerSecond = (windowSteps * 1000) / windowMs;
      stats.framesPerSecond = (windowFrames * 1000) / windowMs;
      stats.frameMsWorst = windowWorst;
      windowStart = now;
      windowSteps = 0;
      windowFrames = 0;
      windowWorst = 0;
    }

    onFrame?.({ now, deltaMs, steps, alpha, workMs: stats.workMs });
  }

  return {
    stats,
    get running() {
      return running;
    },
    start() {
      if (running) return;
      running = true;
      last = clock();
      windowStart = last;
      accumulator = 0;
      handle = scheduler === "raf" ? raf(frame) : setTimer(() => frame(clock()), intervalMs);
    },
    stop() {
      if (!running) return;
      running = false;
      if (scheduler === "raf") caf(handle);
      else clearTimer(handle);
    },
  };
}
