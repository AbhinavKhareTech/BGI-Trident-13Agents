import pino from 'pino';
import { config } from '../../../config';
import { RiskScore, RiskFactor } from '../../core/schema/types';
import { graphEngine } from '../../core/graph/engine';
import { loopDetector } from '../loop-detection/detector';
import { costAnalyzer } from '../cost/analyzer';

const logger = pino({ name: 'risk-scorer' });

interface RiskFactorComputer { name: string; weight: number; compute: (ctx: RiskContext) => Promise<number>; description: string; }
interface RiskContext { entityId: string; entityType: 'deployment' | 'agent' | 'service'; tenantId: string; }

export class RiskScorer {
  private factors: RiskFactorComputer[] = [];
  private riskCache: Map<string, RiskScore> = new Map();
  private cacheTTL = 60000;

  constructor() { this.registerDefaultFactors(); }

  private registerDefaultFactors(): void {
    this.factors.push({
      name: 'blast_radius', weight: 0.3, description: 'Downstream services affected by failure',
      compute: async (ctx) => { const br = await graphEngine.computeBlastRadius(ctx.entityId); return Math.min(1.0, br.totalAffected / 50 + br.criticalPathLength / 10); },
    });
    this.factors.push({
      name: 'dependency_depth', weight: 0.15, description: 'Depth of dependency chain',
      compute: async (ctx) => { const r = await graphEngine.runCypher('MATCH path = (n {id: $id})-[:DEPENDS_ON*]->(d) RETURN max(length(path)) as maxDepth', { id: ctx.entityId }); return Math.min(1.0, (r.records[0]?.get('maxDepth')?.toNumber() ?? 0) / 10); },
    });
    this.factors.push({
      name: 'active_loops', weight: 0.25, description: 'Retry loops or circular calls',
      compute: async (ctx) => { const loops = loopDetector.getActiveLoops(ctx.tenantId).filter((l) => l.path.includes(ctx.entityId)); return loops.length === 0 ? 0 : Math.min(1.0, loops.length * 0.5); },
    });
    this.factors.push({
      name: 'cost_anomaly', weight: 0.15, description: 'Recent cost spikes',
      compute: async (ctx) => { if (ctx.entityType !== 'agent') return 0; const now = new Date(); const bd = await costAnalyzer.analyzeAgent(ctx.tenantId, ctx.entityId, new Date(now.getTime() - 3600000).toISOString(), now.toISOString()); if (bd.anomalies.length === 0) return 0; return Math.min(1.0, Math.max(...bd.anomalies.map((a) => a.deviation)) / 5); },
    });
    this.factors.push({
      name: 'single_point_of_failure', weight: 0.15, description: 'Bottleneck with no redundancy',
      compute: async (ctx) => { const r = await graphEngine.runCypher('MATCH (n {id: $id})<-[:DEPENDS_ON|CALLS]-(d) RETURN count(d) as deps', { id: ctx.entityId }); const deps = r.records[0]?.get('deps')?.toNumber() ?? 0; return deps > 5 ? Math.min(1.0, deps / 20) : 0; },
    });
  }

  async computeRiskScore(entityId: string, entityType: 'deployment' | 'agent' | 'service', tenantId: string): Promise<RiskScore> {
    const cacheKey = `${entityId}:${entityType}`;
    const cached = this.riskCache.get(cacheKey);
    if (cached && Date.now() - new Date(cached.computedAt).getTime() < this.cacheTTL) return cached;

    const ctx: RiskContext = { entityId, entityType, tenantId };
    const computed: RiskFactor[] = [];
    let totalScore = 0; let totalWeight = 0;
    for (const f of this.factors) {
      try { const score = await f.compute(ctx); computed.push({ name: f.name, weight: f.weight, score, description: f.description }); totalScore += score * f.weight; totalWeight += f.weight; }
      catch (err) { logger.error({ err, factor: f.name }, 'Risk factor computation failed'); }
    }
    const normalized = totalWeight > 0 ? totalScore / totalWeight : 0;
    const riskScore: RiskScore = {
      entityId, entityType, score: Math.round(normalized * 1000) / 1000, factors: computed,
      recommendation: normalized >= config.intelligence.riskScoreCritical ? 'block' : normalized >= 0.5 ? 'review' : 'proceed',
      computedAt: new Date().toISOString(),
    };
    this.riskCache.set(cacheKey, riskScore);
    return riskScore;
  }

  async computeBatchRiskScores(entities: Array<{ id: string; type: 'deployment' | 'agent' | 'service'; tenantId: string }>): Promise<RiskScore[]> {
    return Promise.all(entities.map((e) => this.computeRiskScore(e.id, e.type, e.tenantId)));
  }

  addFactor(factor: RiskFactorComputer): void { this.factors.push(factor); }
  clearCache(): void { this.riskCache.clear(); }
}

export const riskScorer = new RiskScorer();
