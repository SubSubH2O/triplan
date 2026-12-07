export interface RateLimiter {
  allow(key: string): boolean;
}

/** Fixed-window per-key rate limiter with bounded map size to avoid memory leaks. */
export function createRateLimiter(opts: { windowMs: number; max: number; maxKeys?: number }): RateLimiter {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const maxKeys = opts.maxKeys ?? 10_000;

  return {
    allow(key: string): boolean {
      const now = Date.now();
      const entry = hits.get(key);

      if (!entry || now >= entry.resetAt) {
        if (hits.size >= maxKeys) {
          hits.clear();
        }
        hits.set(key, { count: 1, resetAt: now + opts.windowMs });
        return true;
      }

      if (entry.count >= opts.max) {
        return false;
      }
      entry.count += 1;
      return true;
    },
  };
}
