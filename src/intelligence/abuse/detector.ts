import pino from 'pino';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../../../config';
import { AbusePattern, NodeType } from '../../core/schema/types';
import { graphEngine } from '../../core/graph/engine';

const logger = pino({ name: 'abuse-detector' });

interface GraphFingerprint {
  tenantId: string; agentId: string;
  nodeTypeDistribution: Record<string, number>;
  edgeTypeDistribution: Record<string, number>;
  depth: number; fanout: number; totalNodes: number; totalEdges: number; hash: string;
}

export class AbuseDetector {
  private fingerprints: Map<string, GraphFingerprint> = new Map();
  private detectedPatterns: Map<string, AbusePattern> = new Map();
  private similarityThreshold: number;

  constructor() { this.similarityThreshold = config.intelligence.abuseSimilarityThreshold; }

  async computeFingerprint(tenantId: string, agentId: string): Promise<GraphFingerprint> {
    const nodeResult = await graphEngine.runCypher(
      `MATCH (agent {id: $agentId, tenantId: $tenantId}) OPTIONAL MATCH (agent)-[*1..5]->(c) WITH agent, collect(DISTINCT c) as nodes UNWIND nodes as n WITH agent, nodes, n.type as nodeType, count(*) as typeCount RETURN collect({type: nodeType, count: typeCount}) as nodeTypes, size(nodes) as totalNodes`,
      { agentId, tenantId }
    );
    const nodeTypeDistribution: Record<string, number> = {};
    const edgeTypeDistribution: Record<string, number> = {};
    let totalNodes = 0;
    if (nodeResult.records.length > 0) {
      totalNodes = nodeResult.records[0].get('totalNodes')?.toNumber?.() ?? 0;
      for (const nt of nodeResult.records[0].get('nodeTypes') ?? []) { if (nt.type) nodeTypeDistribution[nt.type] = nt.count?.toNumber?.() ?? 0; }
    }
    const edgeResult = await graphEngine.runCypher(`MATCH (a {id: $agentId, tenantId: $tenantId})-[r]->(c) RETURN type(r) as edgeType, count(*) as edgeCount`, { agentId, tenantId });
    let totalEdges = 0;
    for (const r of edgeResult.records) { edgeTypeDistribution[r.get('edgeType')] = r.get('edgeCount')?.toNumber?.() ?? 0; totalEdges += r.get('edgeCount')?.toNumber?.() ?? 0; }
    const depthResult = await graphEngine.runCypher(`MATCH path = (a {id: $agentId})-[*]->(l) WHERE NOT (l)-[]->() RETURN max(length(path)) as maxDepth`, { agentId });
    const depth = depthResult.records[0]?.get('maxDepth')?.toNumber?.() ?? 0;
    const fp: GraphFingerprint = { tenantId, agentId, nodeTypeDistribution, edgeTypeDistribution, depth, fanout: totalNodes > 0 ? totalEdges / totalNodes : 0, totalNodes, totalEdges, hash: this.computeHash(nodeTypeDistribution, edgeTypeDistribution, depth) };
    this.fingerprints.set(`${tenantId}:${agentId}`, fp);
    return fp;
  }

  computeSimilarity(fp1: GraphFingerprint, fp2: GraphFingerprint): number {
    const typeSim = this.cosineSimilarity(this.toVector(fp1.nodeTypeDistribution), this.toVector(fp2.nodeTypeDistribution));
    const edgeSim = this.cosineSimilarity(this.toVector(fp1.edgeTypeDistribution), this.toVector(fp2.edgeTypeDistribution));
    const depthSim = 1 - Math.abs(fp1.depth - fp2.depth) / Math.max(fp1.depth, fp2.depth, 1);
    const fanoutSim = 1 - Math.abs(fp1.fanout - fp2.fanout) / Math.max(fp1.fanout, fp2.fanout, 1);
    const sizeSim = 1 - Math.abs(fp1.totalNodes - fp2.totalNodes) / Math.max(fp1.totalNodes, fp2.totalNodes, 1);
    return typeSim * 0.3 + edgeSim * 0.25 + depthSim * 0.15 + fanoutSim * 0.15 + sizeSim * 0.15;
  }

  async detectStructuralClones(tenantId: string): Promise<AbusePattern[]> {
    const patterns: AbusePattern[] = [];
    const fps = [...this.fingerprints.entries()].filter(([k]) => k.startsWith(tenantId)).map(([, fp]) => fp);
    for (let i = 0; i < fps.length; i++) {
      for (let j = i + 1; j < fps.length; j++) {
        const sim = this.computeSimilarity(fps[i], fps[j]);
        if (sim >= this.similarityThreshold) {
          const p: AbusePattern = { id: uuidv4(), tenantId, patternType: 'structural_clone', confidence: sim, evidence: { similarAgentIds: [fps[i].agentId, fps[j].agentId], structuralSimilarity: sim, behavioralSignals: [`Match: ${(sim * 100).toFixed(1)}%`] }, severity: sim > 0.95 ? 'critical' : sim > 0.9 ? 'high' : 'medium', detectedAt: new Date().toISOString() };
          patterns.push(p); this.detectedPatterns.set(p.id, p);
        }
      }
    }
    return patterns;
  }

  async detectResourceExhaustion(tenantId: string): Promise<AbusePattern[]> {
    const result = await graphEngine.runCypher(`MATCH (a:AGENT {tenantId: $tenantId})-[r:CALLS]->(t) WITH a, count(r) as callCount, sum(r.callCount) as totalCalls WHERE totalCalls > 1000 RETURN a.id as agentId, callCount, totalCalls ORDER BY totalCalls DESC LIMIT 20`, { tenantId });
    return result.records.filter((r: any) => r.get('totalCalls').toNumber() > 5000).map((r: any) => ({
      id: uuidv4(), tenantId, patternType: 'resource_exhaustion' as const, confidence: Math.min(1.0, r.get('totalCalls').toNumber() / 10000),
      evidence: { similarAgentIds: [r.get('agentId')], structuralSimilarity: 0, behavioralSignals: [`Total calls: ${r.get('totalCalls').toNumber()}`] },
      severity: (r.get('totalCalls').toNumber() > 10000 ? 'critical' : 'high') as 'critical' | 'high', detectedAt: new Date().toISOString(),
    }));
  }

  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length || a.length === 0) return 0;
    let dot = 0; let nA = 0; let nB = 0;
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; nA += a[i] * a[i]; nB += b[i] * b[i]; }
    const denom = Math.sqrt(nA) * Math.sqrt(nB);
    return denom === 0 ? 0 : dot / denom;
  }

  private toVector(dist: Record<string, number>): number[] { return Object.values(NodeType).map((t) => dist[t] ?? 0); }

  private computeHash(nt: Record<string, number>, et: Record<string, number>, d: number): string {
    const s = JSON.stringify({ nt, et, d }); let h = 0; for (let i = 0; i < s.length; i++) { h = ((h << 5) - h) + s.charCodeAt(i); h |= 0; } return h.toString(36);
  }

  getDetectedPatterns(tenantId?: string): AbusePattern[] { const all = [...this.detectedPatterns.values()]; return tenantId ? all.filter((p) => p.tenantId === tenantId) : all; }
}

export const abuseDetector = new AbuseDetector();
