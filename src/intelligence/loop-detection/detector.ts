import pino from 'pino';
import { config } from '../../../config';
import { DetectedLoop, TelemetryEvent } from '../../core/schema/types';
import { graphEngine } from '../../core/graph/engine';

const logger = pino({ name: 'loop-detector' });

interface CallChain { tenantId: string; agentId: string; chain: Array<{ nodeId: string; timestamp: string; eventType: string }>; startedAt: string; }

export class LoopDetector {
  private activeChains: Map<string, CallChain> = new Map();
  private detectedLoops: Map<string, DetectedLoop> = new Map();
  private maxDepth: number;

  constructor() { this.maxDepth = config.intelligence.loopDetectionDepth; }

  trackCall(event: TelemetryEvent): DetectedLoop | null {
    const chainKey = `${event.tenantId}:${event.agentId}`;
    let chain = this.activeChains.get(chainKey);
    if (!chain) { chain = { tenantId: event.tenantId, agentId: event.agentId, chain: [], startedAt: event.timestamp }; this.activeChains.set(chainKey, chain); }
    chain.chain.push({ nodeId: event.sourceNodeId, timestamp: event.timestamp, eventType: event.eventType });
    const loop = this.detectLoopInChain(chain);
    if (loop) { logger.warn({ loop }, 'Loop detected'); return loop; }
    if (chain.chain.length > this.maxDepth * 2) chain.chain = chain.chain.slice(-this.maxDepth);
    return null;
  }

  private detectLoopInChain(chain: CallChain): DetectedLoop | null {
    const nodeVisits = new Map<string, number[]>();
    for (let i = 0; i < chain.chain.length; i++) { const visits = nodeVisits.get(chain.chain[i].nodeId) ?? []; visits.push(i); nodeVisits.set(chain.chain[i].nodeId, visits); }
    for (const [, visits] of nodeVisits) {
      if (visits.length < 2) continue;
      const prev = visits[visits.length - 2]; const curr = visits[visits.length - 1];
      const cyclePath = chain.chain.slice(prev, curr).map((c) => c.nodeId);
      if (cyclePath.length >= 2 && cyclePath.length <= this.maxDepth) {
        const loopId = `loop:${chain.tenantId}:${cyclePath.join('-')}`;
        const existing = this.detectedLoops.get(loopId);
        if (existing) { existing.callCount++; existing.status = 'active'; return existing; }
        const loop: DetectedLoop = { id: loopId, path: cyclePath, depth: cyclePath.length, callCount: visits.length, totalCost: 0, firstDetected: new Date().toISOString(), status: 'active' };
        this.detectedLoops.set(loopId, loop);
        return loop;
      }
    }
    return null;
  }

  async detectGraphCycles(tenantId: string): Promise<DetectedLoop[]> {
    const result = await graphEngine.runCypher(
      `MATCH (n {tenantId: $tenantId}) WITH collect(n) as nodes UNWIND nodes as s MATCH path = (s)-[:CALLS|ROUTES_TO*2..${this.maxDepth}]->(s) RETURN [node in nodes(path) | node.id] as cyclePath, length(path) as depth LIMIT 100`,
      { tenantId }
    );
    const loops: DetectedLoop[] = []; const seen = new Set<string>();
    for (const record of result.records) {
      const cyclePath = record.get('cyclePath') as string[]; const key = [...cyclePath].sort().join(':');
      if (seen.has(key)) continue; seen.add(key);
      loops.push({ id: `graph-cycle:${tenantId}:${key}`, path: cyclePath, depth: record.get('depth').toNumber(), callCount: 0, totalCost: 0, firstDetected: new Date().toISOString(), status: 'active' });
    }
    return loops;
  }

  detectRetryStorm(events: TelemetryEvent[], windowMs = 10000, threshold = 5): Array<{ agentId: string; retryCount: number; windowStart: string; targetNodeId: string }> {
    const storms: Array<{ agentId: string; retryCount: number; windowStart: string; targetNodeId: string }> = [];
    const groups = new Map<string, TelemetryEvent[]>();
    for (const e of events.filter((e) => e.eventType === 'retry')) { const k = `${e.agentId}:${e.targetNodeId ?? 'unknown'}`; const g = groups.get(k) ?? []; g.push(e); groups.set(k, g); }
    for (const [key, retries] of groups) {
      const sorted = retries.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
      let ws = 0;
      for (let we = 0; we < sorted.length; we++) {
        while (new Date(sorted[we].timestamp).getTime() - new Date(sorted[ws].timestamp).getTime() > windowMs) ws++;
        if (we - ws + 1 >= threshold) { const [agentId, targetNodeId] = key.split(':'); storms.push({ agentId, retryCount: we - ws + 1, windowStart: sorted[ws].timestamp, targetNodeId }); break; }
      }
    }
    return storms;
  }

  getActiveLoops(tenantId?: string): DetectedLoop[] {
    const loops = [...this.detectedLoops.values()].filter((l) => l.status === 'active');
    return tenantId ? loops.filter((l) => l.id.includes(tenantId)) : loops;
  }

  suppressLoop(loopId: string): boolean { const l = this.detectedLoops.get(loopId); if (l) { l.status = 'suppressed'; return true; } return false; }
  resolveLoop(loopId: string): boolean { const l = this.detectedLoops.get(loopId); if (l) { l.status = 'resolved'; return true; } return false; }

  getStats(): { activeChains: number; detectedLoops: number; activeLoops: number } {
    return { activeChains: this.activeChains.size, detectedLoops: this.detectedLoops.size, activeLoops: [...this.detectedLoops.values()].filter((l) => l.status === 'active').length };
  }
}

export const loopDetector = new LoopDetector();
