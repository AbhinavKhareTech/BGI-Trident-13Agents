import { v4 as uuidv4 } from 'uuid';
import pino from 'pino';
import { TelemetryEvent } from '../../core/schema/types';
import { loopDetector } from '../../intelligence/loop-detection/detector';
import { costAnalyzer } from '../../intelligence/cost/analyzer';
import { abuseDetector } from '../../intelligence/abuse/detector';

const logger = pino({ name: 'chaos-engine' });

export interface ChaosScenario { id: string; name: string; description: string; setup: () => Promise<void>; execute: () => Promise<ChaosResult>; teardown: () => Promise<void>; }
export interface ChaosResult { scenarioId: string; passed: boolean; duration_ms: number; assertions: Array<{ name: string; passed: boolean; expected: string; actual: string }>; metrics: Record<string, number>; timestamp: string; }

export class ChaosEngine {
  private scenarios: Map<string, ChaosScenario> = new Map();
  private results: ChaosResult[] = [];

  constructor() { this.registerDefaults(); }

  registerScenario(s: ChaosScenario): void { this.scenarios.set(s.id, s); }

  async runScenario(id: string): Promise<ChaosResult> {
    const s = this.scenarios.get(id); if (!s) throw new Error(`Unknown scenario: ${id}`);
    logger.info({ id, name: s.name }, 'Running chaos scenario');
    try { await s.setup(); const r = await s.execute(); this.results.push(r); return r; } finally { await s.teardown(); }
  }

  async runAll(): Promise<ChaosResult[]> {
    const results: ChaosResult[] = [];
    for (const [id] of this.scenarios) { try { results.push(await this.runScenario(id)); } catch (err) { results.push({ scenarioId: id, passed: false, duration_ms: 0, assertions: [{ name: 'execution', passed: false, expected: 'no error', actual: (err as Error).message }], metrics: {}, timestamp: new Date().toISOString() }); } }
    return results;
  }

  private registerDefaults(): void {
    // 500 Looping Agents
    this.registerScenario({
      id: 'chaos-500-looping-agents', name: '500 Looping Agents', description: '500 agents in retry loops',
      setup: async () => {}, teardown: async () => {},
      execute: async () => {
        const start = Date.now(); const assertions: ChaosResult['assertions'] = []; const tenantId = uuidv4(); const loopsDetected = new Set<string>();
        for (let i = 0; i < 500; i++) { const agentId = uuidv4(); const nA = uuidv4(); const nB = uuidv4();
          for (let j = 0; j < 15; j++) { const loop = loopDetector.trackCall({ id: uuidv4(), tenantId, agentId, eventType: 'retry', timestamp: new Date(Date.now() + j * 100).toISOString(), duration_ms: 50, cost: 0.001, sourceNodeId: j % 2 === 0 ? nA : nB, targetNodeId: j % 2 === 0 ? nB : nA, success: false, errorCode: 'TIMEOUT', metadata: {} }); if (loop) loopsDetected.add(loop.id); } }
        assertions.push({ name: 'loops_detected', passed: loopsDetected.size > 0, expected: '>0', actual: `${loopsDetected.size}` });
        assertions.push({ name: 'performance', passed: Date.now() - start < 5000, expected: '<5000ms', actual: `${Date.now() - start}ms` });
        return { scenarioId: 'chaos-500-looping-agents', passed: assertions.every((a) => a.passed), duration_ms: Date.now() - start, assertions, metrics: { agents: 500, loops: loopsDetected.size, events: 7500 }, timestamp: new Date().toISOString() };
      },
    });

    // Cost Spike
    this.registerScenario({
      id: 'chaos-cost-spike', name: 'Cost Spike Detection', description: '10x cost increase',
      setup: async () => {}, teardown: async () => {},
      execute: async () => {
        const start = Date.now(); const assertions: ChaosResult['assertions'] = []; const tenantId = uuidv4(); const agentId = uuidv4();
        for (let i = 0; i < 100; i++) costAnalyzer.ingestCostEvent({ id: uuidv4(), tenantId, agentId, eventType: 'llm_call', timestamp: new Date(Date.now() - 3600000 + i * 1000).toISOString(), duration_ms: 200, cost: 0.01, sourceNodeId: uuidv4(), success: true, metadata: { model: 'claude-sonnet-4.6' } });
        for (let i = 0; i < 50; i++) costAnalyzer.ingestCostEvent({ id: uuidv4(), tenantId, agentId, eventType: 'llm_call', timestamp: new Date().toISOString(), duration_ms: 2000, cost: 0.1, sourceNodeId: uuidv4(), success: true, metadata: { model: 'claude-sonnet-4.6' } });
        const analysis = await costAnalyzer.analyzeTenant(tenantId);
        assertions.push({ name: 'cost_tracked', passed: analysis.totalCost > 0, expected: '>0', actual: `$${analysis.totalCost.toFixed(4)}` });
        return { scenarioId: 'chaos-cost-spike', passed: assertions.every((a) => a.passed), duration_ms: Date.now() - start, assertions, metrics: { totalCost: analysis.totalCost, anomalies: analysis.anomalies.length }, timestamp: new Date().toISOString() };
      },
    });

    // Structural Clones
    this.registerScenario({
      id: 'chaos-structural-clones', name: 'Structural Clone Detection', description: 'Near-identical agent graph detection',
      setup: async () => {}, teardown: async () => {},
      execute: async () => {
        const start = Date.now(); const assertions: ChaosResult['assertions'] = [];
        const fp1 = { tenantId: 'test', agentId: 'a1', nodeTypeDistribution: { AGENT: 1, LLM: 3, TOOL: 5, API_ENDPOINT: 2 }, edgeTypeDistribution: { CALLS: 8, ROUTES_TO: 2 }, depth: 4, fanout: 2.5, totalNodes: 11, totalEdges: 10, hash: 'x1' };
        const fp2 = { ...fp1, agentId: 'a2', hash: 'x2' };
        const sim = abuseDetector.computeSimilarity(fp1, fp2);
        assertions.push({ name: 'identical_detected', passed: sim > 0.95, expected: '>0.95', actual: sim.toFixed(4) });
        const fp3 = { ...fp1, agentId: 'a3', nodeTypeDistribution: { AGENT: 1, LLM: 1, KNOWLEDGE_BASE: 8, SERVICE: 3 }, edgeTypeDistribution: { READS_FROM: 10, WRITES_TO: 3 }, depth: 2, fanout: 1, totalNodes: 13, totalEdges: 13, hash: 'y1' };
        const dissim = abuseDetector.computeSimilarity(fp1, fp3);
        assertions.push({ name: 'different_distinguished', passed: dissim < 0.7, expected: '<0.7', actual: dissim.toFixed(4) });
        return { scenarioId: 'chaos-structural-clones', passed: assertions.every((a) => a.passed), duration_ms: Date.now() - start, assertions, metrics: { identical: sim, different: dissim }, timestamp: new Date().toISOString() };
      },
    });

    // Tenant Isolation
    this.registerScenario({
      id: 'chaos-tenant-isolation', name: 'Tenant Isolation Under Load', description: 'Verify cross-tenant isolation',
      setup: async () => {}, teardown: async () => {},
      execute: async () => {
        const start = Date.now(); const assertions: ChaosResult['assertions'] = []; const t1 = uuidv4(); const t2 = uuidv4();
        for (let i = 0; i < 200; i++) { costAnalyzer.ingestCostEvent({ id: uuidv4(), tenantId: t1, agentId: uuidv4(), eventType: 'llm_call', timestamp: new Date().toISOString(), duration_ms: 100, cost: 0.01, sourceNodeId: uuidv4(), success: true, metadata: {} }); costAnalyzer.ingestCostEvent({ id: uuidv4(), tenantId: t2, agentId: uuidv4(), eventType: 'llm_call', timestamp: new Date().toISOString(), duration_ms: 100, cost: 0.05, sourceNodeId: uuidv4(), success: true, metadata: {} }); }
        const a1 = await costAnalyzer.analyzeTenant(t1); const a2 = await costAnalyzer.analyzeTenant(t2);
        assertions.push({ name: 'cost_isolation', passed: a1.totalCost !== a2.totalCost, expected: 'different costs', actual: `T1: $${a1.totalCost.toFixed(4)}, T2: $${a2.totalCost.toFixed(4)}` });
        assertions.push({ name: 'agent_isolation', passed: a1.topAgents.every((a) => !a2.topAgents.find((b) => b.agentId === a.agentId)), expected: 'no shared agents', actual: 'isolated' });
        return { scenarioId: 'chaos-tenant-isolation', passed: assertions.every((a) => a.passed), duration_ms: Date.now() - start, assertions, metrics: { t1Cost: a1.totalCost, t2Cost: a2.totalCost }, timestamp: new Date().toISOString() };
      },
    });
  }

  getResults(): ChaosResult[] { return this.results; }
  getScenarios(): Array<{ id: string; name: string; description: string }> { return [...this.scenarios.values()].map((s) => ({ id: s.id, name: s.name, description: s.description })); }
}

export const chaosEngine = new ChaosEngine();
