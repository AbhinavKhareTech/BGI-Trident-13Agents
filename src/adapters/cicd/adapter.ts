import pino from 'pino';
import { RiskScore } from '../../core/schema/types';
import { riskScorer } from '../../intelligence/risk/scorer';
import { graphEngine } from '../../core/graph/engine';

const logger = pino({ name: 'cicd-adapter' });

export interface DeploymentRequest { id: string; tenantId: string; serviceId: string; version: string; changes: Array<{ type: 'add_dependency' | 'remove_dependency' | 'modify_config' | 'scale' | 'new_service'; description: string; affectedNodeIds: string[] }>; requestedBy: string; timestamp: string; }
export interface DeploymentGate { deploymentId: string; decision: 'approved' | 'needs_review' | 'blocked'; riskScore: RiskScore; checks: Array<{ name: string; passed: boolean; message: string; severity: 'info' | 'warning' | 'error' }>; timestamp: string; }

export class CICDAdapter {
  async evaluateDeployment(req: DeploymentRequest): Promise<DeploymentGate> {
    const checks: Array<{ name: string; passed: boolean; message: string; severity: 'info' | 'warning' | 'error' }> = [];
    const riskScore = await riskScorer.computeRiskScore(req.serviceId, 'deployment', req.tenantId);

    // Blast radius
    const br = await graphEngine.computeBlastRadius(req.serviceId);
    checks.push({ name: 'blast_radius', passed: br.totalAffected < 20, message: `Blast radius: ${br.totalAffected} affected nodes`, severity: br.totalAffected > 20 ? 'error' : br.totalAffected > 10 ? 'warning' : 'info' });

    // Cycle check
    for (const change of req.changes) {
      if (change.type === 'add_dependency') {
        let wouldCycle = false;
        for (const tid of change.affectedNodeIds) { const paths = await graphEngine.findPaths(tid, req.serviceId, 10); if (paths.length > 0) { wouldCycle = true; break; } }
        checks.push({ name: 'cycle_check', passed: !wouldCycle, message: wouldCycle ? 'Would create circular dependency' : 'No cycles', severity: wouldCycle ? 'error' : 'info' });
      }
    }

    // Deployment window
    const bh = this.isBusinessHours(); const hr = riskScore.score > 0.7;
    checks.push({ name: 'deployment_window', passed: !hr || !bh, message: hr && bh ? 'High-risk during business hours' : 'Deployment window OK', severity: hr && bh ? 'warning' : 'info' });

    // Change size
    const totalAffected = req.changes.reduce((s, c) => s + c.affectedNodeIds.length, 0);
    checks.push({ name: 'change_size', passed: totalAffected < 50, message: `${totalAffected} nodes affected`, severity: totalAffected > 50 ? 'error' : totalAffected > 20 ? 'warning' : 'info' });

    const hasBlockers = checks.some((c) => !c.passed && c.severity === 'error');
    const hasWarnings = checks.some((c) => !c.passed && c.severity === 'warning');
    const decision: DeploymentGate['decision'] = hasBlockers || riskScore.recommendation === 'block' ? 'blocked' : hasWarnings || riskScore.recommendation === 'review' ? 'needs_review' : 'approved';

    logger.info({ deploymentId: req.id, decision, riskScore: riskScore.score }, 'Deployment evaluated');
    return { deploymentId: req.id, decision, riskScore, checks, timestamp: new Date().toISOString() };
  }

  private isBusinessHours(): boolean { const n = new Date(); return n.getUTCDay() >= 1 && n.getUTCDay() <= 5 && n.getUTCHours() >= 9 && n.getUTCHours() <= 17; }
}

export const cicdAdapter = new CICDAdapter();
