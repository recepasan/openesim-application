// Simple token-bucket rate limiter for eSIM Access (8 req/sec).
// All eSIM Access calls go through one EsimAccessService instance, so
// keeping this in-memory is sufficient for a single backend instance.
// If horizontally scaling, swap to a Redis-backed limiter.

export class TokenBucket {
  private tokens: number;
  private lastRefillMs: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
  ) {
    this.tokens = capacity;
    this.lastRefillMs = Date.now();
  }

  private refill(): void {
    const now = Date.now();
    const elapsedSec = (now - this.lastRefillMs) / 1000;
    if (elapsedSec <= 0) return;
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.refillPerSecond);
    this.lastRefillMs = now;
  }

  async acquire(): Promise<void> {
    while (true) {
      this.refill();
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      const needed = 1 - this.tokens;
      const waitMs = Math.ceil((needed / this.refillPerSecond) * 1000);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}
