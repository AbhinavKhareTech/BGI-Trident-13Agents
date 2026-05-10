import { v4 as uuidv4 } from 'uuid';
import { GraphNode, GraphEdge, TelemetryEvent, Tenant, NodeType, EdgeType } from '../../core/schema/types';

export function createTenant(overrides: Partial<Tenant> = {}): Tenant {
  return { id: uuidv4(), name: `tenant-${Math.random().toString(36).slice(2, 8)}`, tier: 'pro', quotas: { maxAgents: 100, maxCallsPerMinute: 1000, maxCostPerDay: 500 }, status: 'active', createdAt: new Date().toISOString(), ...overrides };
}

export function createNode(type: NodeType, tenantId: string, overrides: Partial<GraphNode> = {}): GraphNode {
  const now = new Date().toISOString();
  return { id: uuidv4(), type, tenantId, label: `${type.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`, properties: {}, metadata: { createdAt: now, updatedAt: now, version: 1, tags: [] }, ...overrides };
}

export function createEdge(type: EdgeType, sourceId: string, targetId: string, tenantId: string, overrides: Partial<GraphEdge> = {}): GraphEdge {
  const now = new Date().toISOString();
  return { id: uuidv4(), type, sourceId, targetId, tenantId, weight: 1, properties: {}, metadata: { createdAt: now, updatedAt: now, callCount: 0, avgLatencyMs: 0 }, ...overrides };
}

export function createTelemetryEvent(tenantId: string, agentId: string, overrides: Partial<TelemetryEvent> = {}): TelemetryEvent {
  return { id: uuidv4(), tenantId, agentId, eventType: 'llm_call', timestamp: new Date().toISOString(), duration_ms: 100 + Math.random() * 500, cost: 0.005 + Math.random() * 0.02, tokens: { input: Math.floor(100 + Math.random() * 900), output: Math.floor(50 + Math.random() * 450) }, sourceNodeId: uuidv4(), success: true, metadata: { model: 'claude-sonnet-4.6' }, ...overrides };
}

export function createAgentGraph(tenantId: string, agentCount = 5, toolCount = 3, llmCount = 2): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes: GraphNode[] = []; const edges: GraphEdge[] = [];
  const tenant = createNode(NodeType.TENANT, tenantId, { label: 'Test Tenant' }); nodes.push(tenant);
  const agents: GraphNode[] = [];
  for (let i = 0; i < agentCount; i++) { const a = createNode(NodeType.AGENT, tenantId, { label: `agent-${i}` }); agents.push(a); nodes.push(a); edges.push(createEdge(EdgeType.OWNS, tenant.id, a.id, tenantId)); }
  const llms: GraphNode[] = [];
  for (let i = 0; i < llmCount; i++) { const l = createNode(NodeType.LLM, tenantId, { label: `llm-${i}`, properties: { model: i === 0 ? 'claude-sonnet-4.6' : 'claude-haiku-4.5' } }); llms.push(l); nodes.push(l); }
  const tools: GraphNode[] = [];
  for (let i = 0; i < toolCount; i++) { const t = createNode(NodeType.TOOL, tenantId, { label: `tool-${i}` }); tools.push(t); nodes.push(t); }
  for (const agent of agents) {
    edges.push(createEdge(EdgeType.CALLS, agent.id, llms[Math.floor(Math.random() * llms.length)].id, tenantId));
    const shuffled = [...tools].sort(() => Math.random() - 0.5);
    for (let i = 0; i < Math.min(1 + Math.floor(Math.random() * 3), tools.length); i++) edges.push(createEdge(EdgeType.CALLS, agent.id, shuffled[i].id, tenantId));
  }
  return { nodes, edges };
}

export function generateEventBatch(tenantId: string, agentIds: string[], count = 100): TelemetryEvent[] {
  const types: TelemetryEvent['eventType'][] = ['llm_call', 'tool_invocation', 'api_request', 'kb_query'];
  return Array.from({ length: count }, () => createTelemetryEvent(tenantId, agentIds[Math.floor(Math.random() * agentIds.length)], { eventType: types[Math.floor(Math.random() * types.length)] })).sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
}
