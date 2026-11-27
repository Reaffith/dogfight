/**
 * Latency injector (Lab 5): artificial delay, jitter and loss on one connection, on the server's
 * receive and send paths. On localhost everything "just works" — netcode has to be built and judged
 * against a real-looking network.
 *
 *   lag     added round-trip time, ms: each direction gets lag/2
 *   jitter  ± ms of round-trip variation: each direction gets a uniform ±jitter/2 on top
 *   drop    % of *lossy* messages thrown away (inputs and snapshots — what a UDP game would lose;
 *           control messages such as join, chat and ping are reliable, as on TCP)
 *
 * Order is kept, as on a WebSocket (TCP): a message never overtakes the previous one, so a delayed
 * message holds back the next — head-of-line blocking, which is what jitter looks like on TCP.
 * Set from the WebSocket URL (?lag=100&jitter=30&drop=2) or live with a { type: "netsim" } message.
 */
export const NETSIM_LIMITS = Object.freeze({ lag: 1000, jitter: 500, drop: 50 });

export interface NetsimSettings {
  readonly lag: number;
  readonly jitter: number;
  readonly drop: number;
}
type Direction = "in" | "out";
interface Pending {
  readonly at: number;
  readonly fn: () => void;
}

/** A query-string value ("100", null, "abc") as a number; anything unusable is 0. */
export function settingFrom(value: string | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export class NetSim {
  #queues: Record<Direction, Pending[]> = { in: [], out: [] };
  #timers: Record<Direction, ReturnType<typeof setTimeout> | undefined> = {
    in: undefined,
    out: undefined,
  };
  readonly random: () => number;
  readonly now: () => number;
  readonly dropped: Record<Direction, number> = { in: 0, out: 0 };
  lag = 0;
  jitter = 0;
  drop = 0;

  constructor(
    settings: Partial<NetsimSettings> = {},
    {
      random = Math.random,
      now = () => performance.now(),
    }: { random?: () => number; now?: () => number } = {},
  ) {
    this.random = random;
    this.now = now;
    this.set(settings);
  }

  set({ lag = 0, jitter = 0, drop = 0 }: Partial<NetsimSettings> = {}): NetsimSettings {
    const clamp = (v: number, max: number) =>
      Math.min(max, Math.max(0, Number.isFinite(v) ? v : 0));
    this.lag = clamp(lag, NETSIM_LIMITS.lag);
    this.jitter = clamp(jitter, NETSIM_LIMITS.jitter);
    this.drop = clamp(drop, NETSIM_LIMITS.drop);
    return this.settings();
  }

  settings(): NetsimSettings {
    return { lag: this.lag, jitter: this.jitter, drop: this.drop };
  }

  get active(): boolean {
    return this.lag > 0 || this.jitter > 0 || this.drop > 0;
  }

  /**
   * Runs `fn` after this direction's simulated delay ("in" = client → server, "out" = server →
   * client). Returns false if the message was dropped.
   */
  deliver(
    direction: Direction,
    fn: () => void,
    { lossy = false }: { lossy?: boolean } = {},
  ): boolean {
    const queue = this.#queues[direction];
    if (!this.active && queue.length === 0) {
      fn();
      return true;
    }
    if (lossy && this.random() * 100 < this.drop) {
      this.dropped[direction] += 1;
      return false;
    }
    const now = this.now();
    const delay = Math.max(0, this.lag / 2 + (this.random() - 0.5) * this.jitter);
    // never before the previous message of this direction: one queue and one timer per direction,
    // because separate setTimeouts with fractional delays can fire out of order
    const at = Math.max(queue.at(-1)?.at ?? 0, now + delay);
    queue.push({ at, fn });
    if (queue.length === 1) this.#arm(direction);
    return true;
  }

  /** Forgets everything still in flight (the connection closed). */
  close(): void {
    for (const direction of ["in", "out"] as const) {
      clearTimeout(this.#timers[direction]);
      this.#queues[direction].length = 0;
    }
  }

  #arm(direction: Direction): void {
    const first = this.#queues[direction][0];
    if (!first) return;
    const wait = Math.max(0, first.at - this.now());
    this.#timers[direction] = setTimeout(() => this.#flush(direction), wait);
  }

  #flush(direction: Direction): void {
    const queue = this.#queues[direction];
    const now = this.now();
    for (let next = queue[0]; next && next.at <= now + 0.5; next = queue[0]) {
      queue.shift();
      next.fn();
    }
    if (queue.length) this.#arm(direction);
  }
}
