/**
 * Lab 7: User Timing spans around the hot parts of a frame — simulate, render, decode, reconcile —
 * so they show up as named blocks in the DevTools Performance panel ("Timings" track) next to the
 * flame chart. Off unless the page has ?marks: performance.mark allocates an entry per call, and
 * the measurement must not change what it measures more than it has to.
 */
let enabled = false;
let calls = 0;

export function enableMarks(on: boolean): void {
  enabled = on;
}

export function span<T>(name: string, fn: () => T): T {
  if (!enabled) return fn();
  const start = `${name}:start`;
  performance.mark(start);
  try {
    return fn();
  } finally {
    performance.measure(name, start);
    // keep the entry buffers from growing for the whole session
    calls += 1;
    if (calls % 2000 === 0) {
      performance.clearMarks();
      performance.clearMeasures();
    }
  }
}
