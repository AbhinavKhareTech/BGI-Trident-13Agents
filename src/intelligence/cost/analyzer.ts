import pino from 'pino';
import { config } from '../../../config';
import { CostBreakdown, CostAnomaly, TelemetryEvent } from '../../core/schema/types';
import { graphEngine } from '../../core/graph/engine';

const logger = pino({ name: 'cost-analyzer' });

interface CostWindow {
  events: TelemetryEvent[];
  totalCost: number;
  byAgent: Map<string, number>;
  byModel: Map<string, number>;
  byTool: Map<string, number>;
}

export class CostAnalyzer {
  private windows: Map<string, CostWindow> = new Map();
  private historicalMeans: Map<string, number> = new Map();
  private historicalStddevs: Map<string, number> = new Map();
  private anomalyThreshold: number;

  constructor() { this.anomalyThreshold = config.intelligence.costAnomalyStddev; }

  ingestCostEvent(event: TelemetryEvent): void {
    const windowKey = `${event.tenantId}:${this.windowKey()}`;
    const window = this.windows.get(windowKey) ?? { events: [], totalCost: 0, byAgent: new Map(), byModel: new Map(), byTool: new Map() };
    window.events.push(event); window.totalCost += event.cost;
    window.byAgent.set(event.agentId, (window.byAgent.get(event.agentId) ?? 0) + event.cost);
    const model = (event.metadata?.model as string) ?? 'unknown';
    window.byModel.set(model, (window.byModel.get(model) ?? 0) + event.cost);
    const tool = (event.metadata?.tool as string) ?? event.eventType;
    window.byTool.set(tool, (window.byTool.get(tool) ?? 0) + event.cost);
    this.windows.set(windowKey, window);
  }

  async analyzeAgent(tenantId: string, agentId: string, periodStart: string, periodEnd: string): Promise<CostBreakdown> {
    const byModel: Record<string, number> = {};
    const byTool: Record<string, number> = {};
    let totalCost = 0;
    const anomalies: CostAnomaly[] = [];

    for (const [key, window] of this.windows) {
      if (!key.startsWith(tenantId)) continue;
      totalCost += window.byAgent.get(agentId) ?? 0;
      for (const evt of window.events.filter((e) => e.agentId === agentId)) {
        const m = (evt.metadata?.model as string) ?? 'unknown'; byModel[m] = (byModel[m] ?? 0) + evt.cost;
        const t = (evt.metadata?.tool as string) ?? evt.eventType; byTool[t] = (byTool[t] ?? 0) + evt.cost;
      }
    }

    // Anomaly detection via exponential moving average
    const agentKey = `${tenantId}:${agentId}:cost`;
    const mean = this.historicalMeans.get(agentKey) ?? totalCost;
    const stddev = this.historicalStddevs.get(agentKey) ?? totalCost * 0.5;
    if (stddev > 0 && totalCost > mean + this.anomalyThreshold * stddev) {
      const deviation = (totalCost - mean) / stddev;
      anomalies.push({ agentId, metric: 'total_cost', expected: mean, actual: totalCost, deviation, severity: deviation > 4 ? 'critical' : deviation > 3 ? 'high' : 'medium', timestamp: new Date().toISOString() });
    }
    const alpha = 0.3;
    this.historicalMeans.set(agentKey, mean * (1 - alpha) + totalCost * alpha);
    this.historicalStddevs.set(agentKey, Math.sqrt((1 - alpha) * (stddev ** 2) + alpha * ((totalCost - mean) ** 2)));
    return { tenantId, agentId, period: { start: periodStart, end: periodEnd }, totalCost, byModel, byTool, anomalies };
  }

  async analyzeTenant(tenantId: string): Promise<{ totalCost: number; topAgents: Array<{ agentId: string; cost: number }>; anomalies: CostAnomaly[] }> {
    let totalCost = 0;
    const agentCosts = new Map<string, number>();
    const anomalies: CostAnomaly[] = [];
    for (const [key, window] of this.windows) {
      if (!key.startsWith(tenantId)) continue;
      totalCost += window.totalCost;
      for (const [agentId, cost] of window.byAgent) agentCosts.set(agentId, (agentCosts.get(agentId) ?? 0) + cost);
    }
    const topAgents = [...agentCosts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([agentId, cost]) => ({ agentId, cost }));
    const tenantKey = `${tenantId}:total_cost`;
    const mean = this.historicalMeans.get(tenantKey) ?? totalCost;
    const stddev = this.historicalStddevs.get(tenantKey) ?? totalCost * 0.5;
    if (stddev > 0 && totalCost > mean + this.anomalyThreshold * stddev)
      anomalies.push({ agentId: 'tenant_aggregate', metric: 'tenant_total_cost', expected: mean, actual: totalCost, deviation: (totalCost - mean) / stddev, severity: 'high', timestamp: new Date().toISOString() });
    return { totalCost, topAgents, anomalies };
  }

  async computeCostPropagation(tenantId: string, agentId: string): Promise<Record<string, number>> {
    const result = await graphEngine.runCypher(`MATCH (a {id: $agentId, tenantId: $tenantId}) MATCH path = (a)-[:CALLS|ROUTES_TO*1..5]->(d) RETURN d.id as nodeId, length(path) as depth`, { agentId, tenantId });
    const propagation: Record<string, number> = {};
    for (const record of result.records) propagation[record.get('nodeId')] = 1 / (record.get('depth').toNumber() + 1);
    return propagation;
  }

  cleanupOldWindows(maxAgeMinutes: number = 60): number {
    const now = Date.now(); let cleaned = 0;
    for (const [key] of this.windows) { const parts = key.split(':'); const dp = parts[parts.length - 1].split('-').map(Number); if (dp.length === 5) { const wt = new Date(Date.UTC(dp[0], dp[1] - 1, dp[2], dp[3], dp[4])); if (now - wt.getTime() > maxAgeMinutes * 60000) { this.windows.delete(key); cleaned++; } } }
    return cleaned;
  }

  private windowKey(): string {
    const n = new Date();
    return `${n.getUTCFullYear()}-${String(n.getUTCMonth() + 1).padStart(2, '0')}-${String(n.getUTCDate()).padStart(2, '0')}-${String(n.getUTCHours()).padStart(2, '0')}-${String(Math.floor(n.getUTCMinutes() / 5) * 5).padStart(2, '0')}`;
  }
}

export const costAnalyzer = new CostAnalyzer();
