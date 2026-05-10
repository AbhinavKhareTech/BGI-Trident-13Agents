import { createClient, RedisClientType } from 'redis';
import pino from 'pino';
import { config } from '../../../config';
import { TelemetryEvent, Tenant } from '../../core/schema/types';

const logger = pino({ name: 'tenant-isolation' });

interface TenantState {
  eventsThisMinute: number;
  costToday: number;
  status: 'active' | 'suspended' | 'rate_limited';
  lastEventAt: string;
}

export class TenantIsolation {
  private redis: RedisClientType | null = null;
  private tenantCache: Map<string, TenantState> = new Map();
  private tenantQuotas: Map<string, Tenant['quotas']> = new Map();

  async connect(): Promise<void> {
    this.redis = createClient({ url: config.redis.url });
    await this.redis.connect();
    logger.info('Tenant isolation Redis connected');
  }

  async disconnect(): Promise<void> { if (this.redis) await this.redis.disconnect(); }

  async registerTenant(tenant: Tenant): Promise<void> {
    this.tenantQuotas.set(tenant.id, tenant.quotas);
    await this.redis?.hSet(`tenant:${tenant.id}`, { status: tenant.status, tier: tenant.tier, maxAgents: tenant.quotas.maxAgents.toString(), maxCallsPerMinute: tenant.quotas.maxCallsPerMinute.toString(), maxCostPerDay: tenant.quotas.maxCostPerDay.toString() });
  }

  async isAllowed(tenantId: string): Promise<boolean> {
    const state = await this.getTenantState(tenantId);
    if (!state) return true;
    if (state.status === 'suspended') return false;
    const quotas = this.tenantQuotas.get(tenantId);
    if (!quotas) return true;
    if (state.eventsThisMinute >= quotas.maxCallsPerMinute || state.costToday >= quotas.maxCostPerDay) {
      await this.setTenantStatus(tenantId, 'rate_limited');
      return false;
    }
    return true;
  }

  async trackEvent(tenantId: string, event: TelemetryEvent): Promise<void> {
    const minuteKey = `rate:${tenantId}:${this.minuteKey()}`;
    const costKey = `cost:${tenantId}:${this.dayKey()}`;
    if (this.redis) {
      await this.redis.incr(minuteKey); await this.redis.expire(minuteKey, 60);
      if (event.cost > 0) { await this.redis.incrByFloat(costKey, event.cost); await this.redis.expire(costKey, 86400); }
    }
    const state = this.tenantCache.get(tenantId) ?? { eventsThisMinute: 0, costToday: 0, status: 'active' as const, lastEventAt: new Date().toISOString() };
    state.eventsThisMinute++; state.costToday += event.cost; state.lastEventAt = event.timestamp;
    this.tenantCache.set(tenantId, state);
  }

  async getTenantState(tenantId: string): Promise<TenantState | null> {
    const cached = this.tenantCache.get(tenantId);
    if (cached) return cached;
    if (this.redis) {
      const [eventsStr, costStr, statusData] = await Promise.all([
        this.redis.get(`rate:${tenantId}:${this.minuteKey()}`), this.redis.get(`cost:${tenantId}:${this.dayKey()}`), this.redis.hGetAll(`tenant:${tenantId}`),
      ]);
      if (Object.keys(statusData).length === 0) return null;
      return { eventsThisMinute: parseInt(eventsStr ?? '0'), costToday: parseFloat(costStr ?? '0'), status: (statusData.status as TenantState['status']) ?? 'active', lastEventAt: new Date().toISOString() };
    }
    return null;
  }

  async getTenantCost(tenantId: string): Promise<number> {
    if (this.redis) { const cost = await this.redis.get(`cost:${tenantId}:${this.dayKey()}`); return parseFloat(cost ?? '0'); }
    return this.tenantCache.get(tenantId)?.costToday ?? 0;
  }

  async setTenantStatus(tenantId: string, status: TenantState['status']): Promise<void> {
    if (this.redis) await this.redis.hSet(`tenant:${tenantId}`, 'status', status);
    const state = this.tenantCache.get(tenantId); if (state) state.status = status;
    logger.warn({ tenantId, status }, 'Tenant status changed');
  }

  async getTopTenantsByCost(limit: number = 10): Promise<Array<{ tenantId: string; cost: number }>> {
    return [...this.tenantCache.entries()].map(([tenantId, state]) => ({ tenantId, cost: state.costToday })).sort((a, b) => b.cost - a.cost).slice(0, limit);
  }

  private minuteKey(): string { const n = new Date(); return `${n.getUTCFullYear()}-${n.getUTCMonth()}-${n.getUTCDate()}-${n.getUTCHours()}-${n.getUTCMinutes()}`; }
  private dayKey(): string { const n = new Date(); return `${n.getUTCFullYear()}-${n.getUTCMonth()}-${n.getUTCDate()}`; }
}

export const tenantIsolation = new TenantIsolation();
