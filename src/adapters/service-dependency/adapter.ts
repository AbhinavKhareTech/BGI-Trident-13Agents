import pino from 'pino';
import { BlastRadius, RiskScore } from '../../core/schema/types';
import { graphEngine } from '../../core/graph/engine';
import { riskScorer } from '../../intelligence/risk/scorer';

const logger = pino({ name: 'service-dependency-adapter' });

interface ServiceInfo { id: string; name: string; type: string; dependencyCount: number; dependentCount: number; riskScore: number; tier: 'critical' | 'important' | 'standard'; }
interface DependencyInfo { sourceId: string; targetId: string; type: string; callCount: number; avgLatencyMs: number; }

export interface ServiceDependencyMap { services: ServiceInfo[]; dependencies: DependencyInfo[]; criticalPaths: string[][]; singlePointsOfFailure: string[]; }

export class ServiceDependencyAdapter {
  async buildDependencyMap(tenantId: string): Promise<ServiceDependencyMap> {
    const sResult = await graphEngine.runCypher(
      `MATCH (s {tenantId: $tenantId}) WHERE s.type IN ['SERVICE','API_ENDPOINT','LLM','TOOL','KNOWLEDGE_BASE'] OPTIONAL MATCH (s)-[oR]->(d) OPTIONAL MATCH (dep)-[iR]->(s) RETURN s.id as id, s.label as name, s.type as type, count(DISTINCT d) as depCount, count(DISTINCT dep) as dependentCount`,
      { tenantId }
    );
    const services: ServiceInfo[] = [];
    for (const r of sResult.records) {
      const dc = r.get('dependentCount')?.toNumber?.() ?? 0;
      services.push({ id: r.get('id'), name: r.get('name'), type: r.get('type'), dependencyCount: r.get('depCount')?.toNumber?.() ?? 0, dependentCount: dc, riskScore: 0, tier: dc > 10 ? 'critical' : dc > 3 ? 'important' : 'standard' });
    }
    const dResult = await graphEngine.runCypher(
      `MATCH (s {tenantId: $tenantId})-[r]->(t) WHERE r.type IN ['DEPENDS_ON','CALLS','ROUTES_TO','READS_FROM'] RETURN s.id as sourceId, t.id as targetId, type(r) as type, r.callCount as callCount, r.avgLatencyMs as avgLatencyMs`,
      { tenantId }
    );
    const deps: DependencyInfo[] = dResult.records.map((r: any) => ({ sourceId: r.get('sourceId'), targetId: r.get('targetId'), type: r.get('type'), callCount: r.get('callCount')?.toNumber?.() ?? 0, avgLatencyMs: r.get('avgLatencyMs') ?? 0 }));
    for (const s of services) { try { s.riskScore = (await riskScorer.computeRiskScore(s.id, 'service', tenantId)).score; } catch {} }
    const criticalPaths = await this.findCriticalPaths(tenantId);
    return { services, dependencies: deps, criticalPaths, singlePointsOfFailure: services.filter((s) => s.dependentCount > 5 && s.tier === 'critical').map((s) => s.id) };
  }

  async simulateFailure(serviceId: string): Promise<{ blastRadius: BlastRadius; riskScore: RiskScore; affectedTenants: string[]; estimatedImpact: string }> {
    const blastRadius = await graphEngine.computeBlastRadius(serviceId, 6);
    const tResult = await graphEngine.runCypher('MATCH (s {id: $id})-[*1..6]->(a) RETURN collect(DISTINCT a.tenantId) as tenants', { id: serviceId });
    const node = await graphEngine.getNode(serviceId);
    const riskScore = await riskScorer.computeRiskScore(serviceId, 'service', node?.tenantId ?? '');
    return { blastRadius, riskScore, affectedTenants: tResult.records[0]?.get('tenants') ?? [], estimatedImpact: blastRadius.totalAffected > 20 ? 'SEVERE' : blastRadius.totalAffected > 5 ? 'MODERATE' : 'LOW' };
  }

  private async findCriticalPaths(tenantId: string): Promise<string[][]> {
    const result = await graphEngine.runCypher(`MATCH (root {tenantId: $tenantId}) WHERE NOT ()-[:DEPENDS_ON]->(root) MATCH path = (root)-[:DEPENDS_ON*]->(leaf) WHERE NOT (leaf)-[:DEPENDS_ON]->() WITH path, length(path) as l ORDER BY l DESC LIMIT 5 RETURN [n in nodes(path) | n.id] as pathIds`, { tenantId });
    return result.records.map((r: any) => r.get('pathIds'));
  }
}

export const serviceDependencyAdapter = new ServiceDependencyAdapter();
