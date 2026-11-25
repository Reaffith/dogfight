/**
 * Token bucket: holds up to `burst` tokens and refills `rate` tokens per second. Each message costs
 * one token; an empty bucket means "too fast". Allows short bursts (typing quickly) but caps the
 * sustained rate. `now` is injectable for tests.
 */
export class TokenBucket {
  #tokens;
  #last;

  constructor(rate, burst = rate, now = () => performance.now()) {
    this.rate = rate;
    this.burst = burst;
    this.now = now;
    this.#tokens = burst;
    this.#last = now();
  }

  take(cost = 1) {
    const t = this.now();
    this.#tokens = Math.min(this.burst, this.#tokens + ((t - this.#last) / 1000) * this.rate);
    this.#last = t;
    if (this.#tokens < cost) return false;
    this.#tokens -= cost;
    return true;
  }

  get tokens() {
    return this.#tokens;
  }
}
