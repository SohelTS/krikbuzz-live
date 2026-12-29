/**
 * Sliding-window limiter: allows `max` hits per `windowMs` for each key.
 */
export class RateLimiter {
  constructor({ max, windowMs }) {
    this.max = max;
    this.windowMs = windowMs;
    this.hits = new Map(); // key -> timestamps within the window
    this.sweeper = setInterval(() => this.#sweep(), Math.max(windowMs, 30_000));
    this.sweeper.unref(); // never keeps the process alive
  }

  /** Records an attempt. Returns { ok: true } or { ok: false, retryAfterMs }. */
  hit(key, now = Date.now()) {
    const recent = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return { ok: false, retryAfterMs: this.windowMs - (now - recent[0]) };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { ok: true, retryAfterMs: 0 };
  }

  /** Counts without recording (used for failed-login throttling). */
  peek(key, now = Date.now()) {
    const recent = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    return recent.length;
  }

  #sweep() {
    const now = Date.now();
    for (const [key, times] of this.hits) {
      const recent = times.filter((t) => now - t < this.windowMs);
      if (recent.length) this.hits.set(key, recent);
      else this.hits.delete(key);
    }
  }

  close() {
    clearInterval(this.sweeper);
  }
}
