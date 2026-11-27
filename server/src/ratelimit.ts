/**
 * Token bucket: holds up to `burst` tokens and refills `rate` tokens per second. Each message costs
 * one token; an empty bucket means "too fast". Allows short bursts (typing quickly) but caps the
 * sustained rate. `now` is injectable for tests.
 */
export class TokenBucket {
  readonly rate: number;
  readonly burst: number;
  readonly now: () => number;
  #tokens: number;
  #last: number;

  constructor(rate: number, burst = rate, now: () => number = () => performance.now()) {
    this.rate = rate;
    this.burst = burst;
    this.now = now;
    this.#tokens = burst;
    this.#last = now();
  }

  take(cost = 1): boolean {
    const t = this.now();
    this.#tokens = Math.min(this.burst, this.#tokens + ((t - this.#last) / 1000) * this.rate);
    this.#last = t;
    if (this.#tokens < cost) return false;
    this.#tokens -= cost;
    return true;
  }

  get tokens(): number {
    return this.#tokens;
  }

  /** Refilled to the brim by now (nothing taken lately): safe to forget. */
  get full(): boolean {
    return this.#tokens + ((this.now() - this.#last) / 1000) * this.rate >= this.burst;
  }
}
