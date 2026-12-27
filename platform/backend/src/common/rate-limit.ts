import { Injectable, OnModuleDestroy } from '@nestjs/common';
import IORedis from 'ioredis';

const LUA_ACQUIRE = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
if count > tonumber(ARGV[2]) then
  return 0
end
return 1
`;

/**
 * Atomic fixed-window limiter. Production uses Redis so every backend instance
 * shares the same counters. The in-memory store is only for isolated unit tests
 * or explicitly selected local development (`RATE_LIMIT_STORE=memory`).
 */
@Injectable()
export class RateLimitService implements OnModuleDestroy {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly redis?: IORedis;

  constructor() {
    const url = process.env.REDIS_URL;
    if (url && process.env.RATE_LIMIT_STORE !== 'memory') {
      this.redis = new IORedis(url, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        retryStrategy: (attempt) => Math.min(attempt * 100, 1000),
      });
      this.redis.on('error', () => undefined);
    }
  }

  async tryAcquire(
    key: string,
    max: number,
    windowMs: number,
    now = Date.now(),
  ): Promise<boolean> {
    if (!Number.isFinite(max) || max <= 0 || !Number.isFinite(windowMs) || windowMs <= 0) {
      return false;
    }
    if (this.redis) {
      try {
        if (this.redis.status === 'wait') await this.redis.connect();
        const window = Math.floor(now / windowMs);
        const result = await this.redis.eval(
          LUA_ACQUIRE,
          1,
          `rate-limit:${key}:${window}`,
          String(windowMs),
          String(max),
        );
        return result === 1;
      } catch {
        // Fail closed when the shared limiter cannot be reached.
        return false;
      }
    }

    const start = Math.floor(now / windowMs) * windowMs;
    const current = this.windows.get(key);
    if (!current || current.start !== start) {
      this.windows.set(key, { start, count: 1 });
      return true;
    }
    if (current.count >= max) return false;
    current.count += 1;
    return true;
  }

  async reset(key: string): Promise<void> {
    this.windows.delete(key);
    if (this.redis) {
      const keys = await this.redis.keys(`rate-limit:${key}:*`);
      if (keys.length) await this.redis.del(...keys);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) await this.redis.quit().catch(() => undefined);
  }
}
