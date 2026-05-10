import { Router, Request, Response } from 'express';
import { authenticate, authorize } from '../auth/jwt';
import { graphEngine } from '../../core/graph/engine';
import { validationPipeline } from '../../core/validation/pipeline';
import { costAnalyzer } from '../../intelligence/cost/analyzer';
import { loopDetector } from '../../intelligence/loop-detection/detector';
import { riskScorer } from '../../intelligence/risk/scorer';
import { abuseDetector } from '../../intelligence/abuse/detector';
import { runtimeEngine } from '../../runtime/engine/runtime';
import { tenantIsolation } from '../../ingestion/tenant/isolation';
import { NodeType } from '../../core/schema/types';

// ── Graph ───────────────────────────────────────────────
export const graphRouter = Router();
graphRouter.use(authenticate);

graphRouter.get('/snapshot/:tenantId', async (req: Request, res: Response) => {
  try { res.json(await graphEngine.getSnapshot(req.params.tenantId)); } catch { res.status(500).json({ error: 'Failed to get snapshot' }); }
});
graphRouter.post('/nodes', authorize('admin', 'operator'), async (req: Request, res: Response) => {
  try { const { type, tenantId, label, properties } = req.body; if (!Object.values(NodeType).includes(type)) { res.status(400).json({ error: `Invalid node type: ${type}` }); return; } res.status(201).json(await graphEngine.createNode(type, tenantId, label, properties)); } catch { res.status(500).json({ error: 'Failed to create node' }); }
});
graphRouter.get('/nodes/:nodeId', async (req: Request, res: Response) => {
  try { const n = await graphEngine.getNode(req.params.nodeId); if (!n) { res.status(404).json({ error: 'Not found' }); return; } res.json(n); } catch { res.status(500).json({ error: 'Failed to get node' }); }
});
graphRouter.put('/nodes/:nodeId', authorize('admin', 'operator'), async (req: Request, res: Response) => {
  try { const n = await graphEngine.updateNode(req.params.nodeId, req.body); if (!n) { res.status(404).json({ error: 'Not found' }); return; } res.json(n); } catch { res.status(500).json({ error: 'Failed to update' }); }
});
graphRouter.delete('/nodes/:nodeId', authorize('admin'), async (req: Request, res: Response) => {
  try { res.json({ deleted: await graphEngine.deleteNode(req.params.nodeId) }); } catch { res.status(500).json({ error: 'Failed to delete' }); }
});
graphRouter.post('/edges', authorize('admin', 'operator'), async (req: Request, res: Response) => {
  try { const { type, sourceId, targetId, tenantId, properties } = req.body; res.status(201).json(await graphEngine.createEdge(type, sourceId, targetId, tenantId, properties)); } catch { res.status(500).json({ error: 'Failed to create edge' }); }
});
graphRouter.get('/paths/:sourceId/:targetId', async (req: Request, res: Response) => {
  try { res.json({ paths: await graphEngine.findPaths(req.params.sourceId, req.params.targetId, parseInt(req.query.maxDepth as string) || 10) }); } catch { res.status(500).json({ error: 'Failed to find paths' }); }
});
graphRouter.get('/blast-radius/:nodeId', async (req: Request, res: Response) => {
  try { res.json(await graphEngine.computeBlastRadius(req.params.nodeId, parseInt(req.query.maxDepth as string) || 5)); } catch { res.status(500).json({ error: 'Failed to compute blast radius' }); }
});
graphRouter.post('/validate', authorize('admin', 'operator'), async (req: Request, res: Response) => {
  try { res.json(await validationPipeline.validate(req.body.nodes, req.body.edges)); } catch { res.status(500).json({ error: 'Validation failed' }); }
});

// ── Intelligence ────────────────────────────────────────
export const intelligenceRouter = Router();
intelligenceRouter.use(authenticate);

intelligenceRouter.get('/cost/:tenantId', async (req: Request, res: Response) => {
  try { res.json(await costAnalyzer.analyzeTenant(req.params.tenantId)); } catch { res.status(500).json({ error: 'Cost analysis failed' }); }
});
intelligenceRouter.get('/cost/:tenantId/:agentId', async (req: Request, res: Response) => {
  try { const now = new Date(); res.json(await costAnalyzer.analyzeAgent(req.params.tenantId, req.params.agentId, (req.query.start as string) ?? new Date(now.getTime() - 3600000).toISOString(), (req.query.end as string) ?? now.toISOString())); } catch { res.status(500).json({ error: 'Agent cost analysis failed' }); }
});
intelligenceRouter.get('/loops/:tenantId', async (req: Request, res: Response) => {
  try { res.json({ activeLoops: loopDetector.getActiveLoops(req.params.tenantId), graphCycles: await loopDetector.detectGraphCycles(req.params.tenantId), stats: loopDetector.getStats() }); } catch { res.status(500).json({ error: 'Loop detection failed' }); }
});
intelligenceRouter.post('/loops/:loopId/suppress', authorize('admin', 'operator'), async (req: Request, res: Response) => { res.json({ suppressed: loopDetector.suppressLoop(req.params.loopId) }); });
intelligenceRouter.get('/risk/:entityId', async (req: Request, res: Response) => {
  try { res.json(await riskScorer.computeRiskScore(req.params.entityId, (req.query.type as any) ?? 'service', req.query.tenantId as string)); } catch { res.status(500).json({ error: 'Risk scoring failed' }); }
});
intelligenceRouter.post('/risk/batch', async (req: Request, res: Response) => {
  try { res.json({ scores: await riskScorer.computeBatchRiskScores(req.body.entities) }); } catch { res.status(500).json({ error: 'Batch risk scoring failed' }); }
});
intelligenceRouter.get('/abuse/:tenantId', async (req: Request, res: Response) => {
  try { const [clones, exhaustion] = await Promise.all([abuseDetector.detectStructuralClones(req.params.tenantId), abuseDetector.detectResourceExhaustion(req.params.tenantId)]); res.json({ clones, exhaustion, all: abuseDetector.getDetectedPatterns(req.params.tenantId) }); } catch { res.status(500).json({ error: 'Abuse detection failed' }); }
});

// ── Runtime ─────────────────────────────────────────────
export const runtimeRouter = Router();
runtimeRouter.use(authenticate);
runtimeRouter.get('/alerts', async (req: Request, res: Response) => { res.json({ alerts: runtimeEngine.getAlerts(req.query.tenantId as string | undefined, req.query.severity as string | undefined), stats: runtimeEngine.getStats() }); });
runtimeRouter.post('/alerts/:alertId/acknowledge', authorize('admin', 'operator'), async (req: Request, res: Response) => { res.json({ acknowledged: runtimeEngine.acknowledgeAlert(req.params.alertId) }); });

// ── Tenant ──────────────────────────────────────────────
export const tenantRouter = Router();
tenantRouter.use(authenticate);
tenantRouter.get('/:tenantId/state', async (req: Request, res: Response) => {
  try { res.json({ state: await tenantIsolation.getTenantState(req.params.tenantId), cost: await tenantIsolation.getTenantCost(req.params.tenantId) }); } catch { res.status(500).json({ error: 'Failed to get tenant state' }); }
});
tenantRouter.get('/top-cost', authorize('admin'), async (req: Request, res: Response) => {
  try { res.json({ tenants: await tenantIsolation.getTopTenantsByCost(parseInt(req.query.limit as string) || 10) }); } catch { res.status(500).json({ error: 'Failed to get top tenants' }); }
});

// ── Health ──────────────────────────────────────────────
export const healthRouter = Router();
healthRouter.get('/health', (_req: Request, res: Response) => { res.json({ status: 'healthy', timestamp: new Date().toISOString(), version: '1.0.0', components: { runtime: runtimeEngine.getStats(), loops: loopDetector.getStats() } }); });
healthRouter.get('/ready', async (_req: Request, res: Response) => { try { await graphEngine.runCypher('RETURN 1'); res.json({ status: 'ready' }); } catch { res.status(503).json({ status: 'not_ready' }); } });
