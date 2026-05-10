import { createClient, RedisClientType } from 'redis';
import pino from 'pino';
import { config } from '../../../config';

const logger = pino({ name: 'runtime-cache' });

export class RuntimeCache {
  private redis: RedisClientType | null = null;
  private localCache: Map<string, { value: string; expiresAt: number }> = new Map();

  async connect(): Promise<void> {
    try { this.redis = createClient({ url: config.redis.url }); await this.redis.connect(); logger.info('Runtime cache connected'); }
    catch (err) { logger.warn({ err }, 'Redis unavailable, using local cache only'); }
  }

  async disconnect(): Promise<void> { if (this.redis) await this.redis.disconnect(); }

  async get<T>(key: string): Promise<T | null> {
    const local = this.localCache.get(key);
    if (local && local.expiresAt > Date.now()) return JSON.parse(local.value);
    if (this.redis) { try { const v = await this.redis.get(key); if (v) { this.localCache.set(key, { value: v, expiresAt: Date.now() + 5000 }); return JSON.parse(v); } } catch {} }
    return null;
  }

  async set(key: string, value: unknown, ttlSeconds: number = 60): Promise<void> {
    const s = JSON.stringify(value);
    this.localCache.set(key, { value: s, expiresAt: Date.now() + ttlSeconds * 1000 });
    if (this.redis) { try { await this.redis.set(key, s, { EX: ttlSeconds }); } catch {} }
  }

  async delete(key: string): Promise<void> { this.localCache.delete(key); if (this.redis) { try { await this.redis.del(key); } catch {} } }

  async invalidatePattern(pattern: string): Promise<number> {
    let count = 0;
    for (const k of this.localCache.keys()) { if (k.includes(pattern)) { this.localCache.delete(k); count++; } }
    if (this.redis) { try { const keys = await this.redis.keys(`*${pattern}*`); if (keys.length > 0) { await this.redis.del(keys); count += keys.length; } } catch {} }
    return count;
  }
}

export const runtimeCache = new RuntimeCache();
