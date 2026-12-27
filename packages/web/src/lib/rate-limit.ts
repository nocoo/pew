/**
 * Simple rate limiting utilities.
 *
 * Tracks request counts in memory within sliding time windows.
 * No external dependencies (Redis, etc.) required.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RateLimitConfig {
  /** Maximum requests allowed within the window */
  maxRequests: number;
  /** Time window in seconds */
  windowSeconds: number;
}

export interface RateLimitResult {
  /** Whether the request is allowed */
  allowed: boolean;
  /** Requests made in current window */
  current: number;
  /** Maximum allowed requests */
  limit: number;
  /** Seconds until window resets (approximate) */
  retryAfter: number;
}

// ---------------------------------------------------------------------------
// In-Memory Sliding-Window Rate Limiter
// ---------------------------------------------------------------------------

/**
 * Simple in-memory rate limiter using a sliding window of timestamps.
 * Suitable for single-instance deployments (e.g. Cloudflare Workers, single Node process).
 * State is lost on restart — this is acceptable for brute-force mitigation.
 *
 * Memory hygiene: an opportunistic sweep runs at most once per
 * {@link SWEEP_INTERVAL_MS} during `check()` calls. The sweep walks every
 * tracked key, prunes timestamps older than the longest window currently in
 * use, and removes keys whose timestamp arrays end up empty. This bounds
 * long-running memory growth without introducing timers (Workers-friendly).
 */
const SWEEP_INTERVAL_MS = 60_000;

class InMemoryRateLimiter {
  private windows = new Map<string, number[]>();
  private lastSweepAt = 0;
  /** Track the largest window we've ever seen so the sweep cutoff is safe. */
  private maxWindowMs = 0;

  /** Clear all tracked windows (useful for testing). */
  reset(): void {
    this.windows.clear();
    this.lastSweepAt = 0;
    this.maxWindowMs = 0;
  }

  /** Number of tracked keys. Exposed for tests / observability. */
  size(): number {
    return this.windows.size;
  }

  /**
   * Check (and record) a request.
   * @param key   - Unique key (e.g. "team-join:<userId>")
   * @param config - max requests + window size
   */
  check(key: string, config: RateLimitConfig): RateLimitResult {
    const now = Date.now();
    const windowMs = config.windowSeconds * 1000;
    const cutoff = now - windowMs;

    if (windowMs > this.maxWindowMs) {
      this.maxWindowMs = windowMs;
    }

    // Get existing timestamps and prune expired ones
    const timestamps = (this.windows.get(key) ?? []).filter((t) => t > cutoff);

    const allowed = timestamps.length < config.maxRequests;
    if (allowed) {
      timestamps.push(now);
    }

    if (timestamps.length === 0) {
      // Abandoned key after pruning — drop instead of storing []
      this.windows.delete(key);
    } else {
      this.windows.set(key, timestamps);
    }

    this.maybeSweep(now);

    return {
      allowed,
      current: timestamps.length,
      limit: config.maxRequests,
      retryAfter: allowed ? 0 : Math.ceil(((timestamps[0] ?? now) + windowMs - now) / 1000),
    };
  }

  checkAll(keyPrefix: string, configs: readonly RateLimitConfig[]): RateLimitResult {
    const now = Date.now();
    const evaluated = configs.map((config) => {
      const windowMs = config.windowSeconds * 1000;
      if (windowMs > this.maxWindowMs) {
        this.maxWindowMs = windowMs;
      }
      const key = `${keyPrefix}:${config.windowSeconds}s`;
      const cutoff = now - windowMs;
      const timestamps = (this.windows.get(key) ?? []).filter((t) => t > cutoff);
      return { key, config, windowMs, timestamps };
    });

    const violated = evaluated.filter((item) => item.timestamps.length >= item.config.maxRequests);
    if (violated.length > 0) {
      for (const item of evaluated) {
        if (item.timestamps.length === 0) {
          this.windows.delete(item.key);
        } else {
          this.windows.set(item.key, item.timestamps);
        }
      }
      this.maybeSweep(now);
      let worst = violated[0]!;
      let maxRetryAfter = 1;
      for (const item of violated) {
        const retryAfter = Math.max(
          1,
          Math.ceil(((item.timestamps[0] ?? now) + item.windowMs - now) / 1000),
        );
        if (retryAfter >= maxRetryAfter) {
          maxRetryAfter = retryAfter;
          worst = item;
        }
      }
      return {
        allowed: false,
        current: worst.timestamps.length,
        limit: worst.config.maxRequests,
        retryAfter: maxRetryAfter,
      };
    }

    for (const item of evaluated) {
      item.timestamps.push(now);
      this.windows.set(item.key, item.timestamps);
    }
    this.maybeSweep(now);

    const primary = evaluated[0];
    return {
      allowed: true,
      current: primary?.timestamps.length ?? 0,
      limit: primary?.config.maxRequests ?? 0,
      retryAfter: 0,
    };
  }

  /**
   * Sweep all tracked keys at most once per {@link SWEEP_INTERVAL_MS}, dropping
   * entries whose timestamps are all older than the largest window seen.
   * This catches keys that are touched once and then never again (the source
   * of unbounded growth).
   */
  private maybeSweep(now: number): void {
    if (now - this.lastSweepAt < SWEEP_INTERVAL_MS) return;
    this.lastSweepAt = now;

    const cutoff = now - this.maxWindowMs;
    for (const [key, timestamps] of this.windows) {
      const live = timestamps.filter((t) => t > cutoff);
      if (live.length === 0) {
        this.windows.delete(key);
      } else if (live.length !== timestamps.length) {
        this.windows.set(key, live);
      }
    }
  }
}

/** Singleton in-memory rate limiter */
export const inMemoryRateLimiter = new InMemoryRateLimiter();

// ---------------------------------------------------------------------------
// Default Configurations
// ---------------------------------------------------------------------------

/** Rate limit for team join attempts: 5 per minute per user */
export const TEAM_JOIN_RATE_LIMIT: RateLimitConfig = {
  maxRequests: 5,
  windowSeconds: 60,
};

/** Rate limit for auth code generation: 10 per hour per IP */
export const AUTH_CODE_GENERATE_RATE_LIMIT: RateLimitConfig = {
  maxRequests: 10,
  windowSeconds: 3600, // 1 hour
};

/** Rate limit for auth code verification: 5 per minute per IP */
export const AUTH_CODE_VERIFY_RATE_LIMIT: RateLimitConfig = {
  maxRequests: 5,
  windowSeconds: 60,
};

/** Rate limit for CLI auth callback: 10 per hour per IP */
export const AUTH_CLI_RATE_LIMIT: RateLimitConfig = {
  maxRequests: 10,
  windowSeconds: 3600, // 1 hour
};

export const INGEST_BURST_RATE_LIMIT: RateLimitConfig = {
  maxRequests: 60,
  windowSeconds: 60,
};

export const INGEST_HOURLY_RATE_LIMIT: RateLimitConfig = {
  maxRequests: 500,
  windowSeconds: 3600,
};

export const INGEST_DAILY_RATE_LIMIT: RateLimitConfig = {
  maxRequests: 2000,
  windowSeconds: 86400,
};

export const INGEST_RATE_LIMITS: readonly RateLimitConfig[] = [
  INGEST_BURST_RATE_LIMIT,
  INGEST_HOURLY_RATE_LIMIT,
  INGEST_DAILY_RATE_LIMIT,
];

// ---------------------------------------------------------------------------
// Client IP extraction
// ---------------------------------------------------------------------------

/**
 * Best-effort extraction of the client IP from a Request.
 *
 * Order of precedence:
 * 1. `x-forwarded-for` (first hop)
 * 2. `x-real-ip`
 * 3. `cf-connecting-ip` (Cloudflare)
 *
 * Falls back to "unknown" so rate limiting still applies as a global bucket
 * for requests where no proxy header is present.
 */
export function getClientIp(request: Request): string {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }

  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp.trim();

  const cf = request.headers.get("cf-connecting-ip");
  if (cf) return cf.trim();

  return "unknown";
}
