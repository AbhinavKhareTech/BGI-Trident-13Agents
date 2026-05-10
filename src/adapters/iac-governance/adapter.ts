import pino from 'pino';
import { v4 as uuidv4 } from 'uuid';
import { NodeType, EdgeType, RiskScore } from '../../core/schema/types';
import { graphEngine } from '../../core/graph/engine';

const logger = pino({ name: 'iac-governance-adapter' });

interface TerraformResource { address: string; type: string; action: 'create' | 'update' | 'delete' | 'replace' | 'no-op'; dependencies: string[]; provider: string; attributes: Record<string, unknown>; }
export interface TerraformPlan { id: string; tenantId: string; resources: TerraformResource[]; timestamp: string; }
interface PolicyViolation { resource: string; policy: string; severity: 'low' | 'medium' | 'high' | 'critical'; message: string; }
interface DependencyImpact { resource: string; action: string; downstreamResources: string[]; blastRadius: number; }
export interface IaCImpactAnalysis { planId: string; totalResources: number; impactSummary: { creates: number; updates: number; deletes: number; replaces: number }; riskAssessment: RiskScore; violations: PolicyViolation[]; dependencyImpact: DependencyImpact[]; recommendation: 'apply' | 'review' | 'reject'; timestamp: string; }

interface PolicyRule { name: string; appliesTo: (r: TerraformResource) => boolean; check: (r: TerraformResource, p: TerraformPlan) => PolicyViolation | null; }

export class IaCGovernanceAdapter {
  private policies: PolicyRule[] = [];

  constructor() {
    // No public storage
    this.policies.push({ name: 'no_public_storage', appliesTo: (r) => r.type.includes('s3_bucket') || r.type.includes('storage_bucket'), check: (r) => { const acl = r.attributes?.acl as string; return (acl === 'public-read' || acl === 'public-read-write') ? { resource: r.address, policy: 'no_public_storage', severity: 'critical', message: 'Public storage not allowed' } : null; } });
    // Encrypted databases
    this.policies.push({ name: 'encrypted_databases', appliesTo: (r) => r.type.includes('db_instance') || r.type.includes('rds'), check: (r) => r.attributes?.storage_encrypted === false ? { resource: r.address, policy: 'encrypted_databases', severity: 'critical', message: 'Database must be encrypted' } : null });
    // Deletion protection
    this.policies.push({ name: 'deletion_protection', appliesTo: (r) => r.action === 'delete', check: (r, p) => { const dependents = p.resources.filter((o) => o.dependencies.includes(r.address) && o.action === 'no-op'); return dependents.length > 0 ? { resource: r.address, policy: 'deletion_protection', severity: 'high', message: `Deleting while ${dependents.length} resources depend on it` } : null; } });
    // Least privilege IAM
    this.policies.push({ name: 'least_privilege_iam', appliesTo: (r) => r.type.includes('iam') && r.type.includes('policy'), check: (r) => { const pol = JSON.stringify(r.attributes?.policy ?? ''); return pol.includes('"*"') && pol.includes('"Action": "*"') ? { resource: r.address, policy: 'least_privilege_iam', severity: 'critical', message: 'Wildcard IAM violates least-privilege' } : null; } });
  }

  async analyzePlan(plan: TerraformPlan): Promise<IaCImpactAnalysis> {
    const violations: PolicyViolation[] = [];
    const dependencyImpact: DependencyImpact[] = [];
    const impactSummary = { creates: plan.resources.filter((r) => r.action === 'create').length, updates: plan.resources.filter((r) => r.action === 'update').length, deletes: plan.resources.filter((r) => r.action === 'delete').length, replaces: plan.resources.filter((r) => r.action === 'replace').length };

    for (const resource of plan.resources) {
      for (const policy of this.policies) { if (policy.appliesTo(resource)) { const v = policy.check(resource, plan); if (v) violations.push(v); } }
      if (resource.action === 'delete' || resource.action === 'replace') {
        const downstream = plan.resources.filter((r) => r.dependencies.includes(resource.address)).map((r) => r.address);
        dependencyImpact.push({ resource: resource.address, action: resource.action, downstreamResources: downstream, blastRadius: downstream.length });
      }
    }

    const deleteCount = impactSummary.deletes + impactSummary.replaces;
    const criticalViolations = violations.filter((v) => v.severity === 'critical').length;
    const score = Math.min(1.0, deleteCount * 0.1 + criticalViolations * 0.3 + violations.length * 0.05);

    const riskAssessment: RiskScore = {
      entityId: plan.id, entityType: 'deployment', score,
      factors: [
        { name: 'destructive_actions', weight: 0.3, score: Math.min(1, deleteCount / 10), description: `${deleteCount} destructive actions` },
        { name: 'policy_violations', weight: 0.35, score: Math.min(1, violations.length / 5), description: `${violations.length} policy violations` },
        { name: 'dependency_blast', weight: 0.2, score: Math.min(1, Math.max(0, ...dependencyImpact.map((d) => d.blastRadius)) / 10), description: 'Dependency cascade risk' },
        { name: 'change_volume', weight: 0.15, score: Math.min(1, plan.resources.filter((r) => r.action !== 'no-op').length / 20), description: `${plan.resources.length} resources` },
      ],
      recommendation: criticalViolations > 0 ? 'block' : violations.length > 3 ? 'review' : 'proceed',
      computedAt: new Date().toISOString(),
    };

    return { planId: plan.id, totalResources: plan.resources.length, impactSummary, riskAssessment, violations, dependencyImpact, recommendation: criticalViolations > 0 ? 'reject' : violations.length > 3 ? 'review' : 'apply', timestamp: new Date().toISOString() };
  }

  addPolicy(policy: PolicyRule): void { this.policies.push(policy); }
}

export const iacGovernanceAdapter = new IaCGovernanceAdapter();
