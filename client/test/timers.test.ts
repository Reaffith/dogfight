/** Lab 7: the loop's accumulator and the connection's backoff, driven by Vitest's fake timers. */
import { afterEach, describe, expect, test, vi } from "vitest";
import { createLoop } from "../src/loop.ts";
import { Connection, type SocketLike } from "../src/net/connection.ts";

afterEach(() => vi.useRealTimers());

describe("the fixed-step loop on fake timers", () => {
  /** setInterval is faked; the loop's clock advances by the interval on every tick, plus any hitch. */
  function fakeLoop(intervalMs: number) {
    vi.useFakeTimers();
    let now = 0;
    const alphas: number[] = [];
    const steps: number[] = [];
    let hitch = 0;
    const loop = createLoop({
      scheduler: "interval",
      intervalMs,
      clock: () => now,
      setTimer: (cb, ms) =>
        setInterval(() => {
          now += ms + hitch;
          hitch = 0;
          cb();
        }, ms),
      clearTimer: (h) => clearInterval(h),
      simulate: () => {},
      render: (alpha) => alphas.push(alpha),
      onFrame: (f) => steps.push(f.steps),
    });
    return { loop, alphas, steps, hitchNext: (ms: number) => (hitch = ms) };
  }

  test("16 ms frames still give exactly 60 steps per simulated second", () => {
    const { loop, alphas } = fakeLoop(16);
    loop.start();
    vi.advanceTimersByTime(16 * 1000); // 1000 frames = 16 s
    expect(loop.stats.totalSteps).toBe(Math.floor((16 * 1000) / (1000 / 60) + 1e-9));
    expect(Math.min(...alphas)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...alphas)).toBeLessThan(1);
    loop.stop();
  });

  test("a 1 s hitch is clamped to 0.25 s: 15 catch-up steps, not 60 (no spiral of death)", () => {
    const { loop, steps, hitchNext } = fakeLoop(16);
    loop.start();
    vi.advanceTimersByTime(160);
    hitchNext(1000);
    vi.advanceTimersByTime(16);
    expect(steps.at(-1)).toBe(15);
    loop.stop();
    const before = loop.stats.totalFrames;
    vi.advanceTimersByTime(1000);
    expect(loop.stats.totalFrames).toBe(before);
  });
});

describe("reconnecting connection on fake timers", () => {
  class FakeSocket implements SocketLike {
    static all: FakeSocket[] = [];
    binaryType: BinaryType = "blob";
    readyState = 0;
    onopen: ((ev: Event) => unknown) | null = null;
    onmessage: ((ev: MessageEvent) => unknown) | null = null;
    onerror: ((ev: Event) => unknown) | null = null;
    onclose: ((ev: CloseEvent) => unknown) | null = null;
    readonly url: string;
    constructor(url: string) {
      this.url = url;
      FakeSocket.all.push(this);
    }
    send() {}
    close() {
      this.readyState = 3;
    }
    drop(code = 1006) {
      this.readyState = 3;
      // Node has no CloseEvent; an Event with the three fields is one, structurally
      this.onclose?.(Object.assign(new Event("close"), { code, reason: "", wasClean: false }));
    }
  }

  test("retries after 0.75 × min(max, base · 2ⁿ⁻¹), exactly when the timer says", () => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    const conn = new Connection("ws://x/ws", {
      WebSocketImpl: FakeSocket,
      baseMs: 500,
      maxMs: 8000,
      random: () => 0.5,
    });
    conn.connect();
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      FakeSocket.all.at(-1)?.drop();
      delays.push(conn.retryInMs);
      vi.advanceTimersByTime(conn.retryInMs - 1);
      expect(FakeSocket.all).toHaveLength(i + 1); // not yet
      vi.advanceTimersByTime(1);
      expect(FakeSocket.all).toHaveLength(i + 2);
    }
    expect(delays).toEqual([375, 750, 1500, 3000, 6000, 6000]);
    conn.close();
  });
});
