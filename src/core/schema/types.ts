import { z } from 'zod';

// ─── Node Types ───────────────────────────────────────────

export enum NodeType {
  TENANT = 'TENANT',
  AGENT = 'AGENT',
  LLM = 'LLM',
  TOOL = 'TOOL',
  API_ENDPOINT = 'API_ENDPOINT',
  KNOWLEDGE_BASE = 'KNOWLEDGE_BASE',
  SERVICE = 'SERVICE',
  DEPLOYMENT = 'DEPLOYMENT',
  INFRASTRUCTURE = 'INFRASTRUCTURE',
}

export enum EdgeType {
  OWNS = 'OWNS',
  CALLS = 'CALLS',
  DEPENDS_ON = 'DEPENDS_ON',
  ROUTES_TO = 'ROUTES_TO',
  READS_FROM = 'READS_FROM',
  WRITES_TO = 'WRITES_TO',
  DEPLOYED_ON = 'DEPLOYED_ON',
  GOVERNED_BY = 'GOVERNED_BY',
  SIMILAR_TO = 'SIMILAR_TO',
}

// ─── Zod Schemas ──────────────────────────────────────────

export const NodePropertiesSchema = z.record(z.string(), z.unknown());

export const GraphNodeSchema = z.object({
  id: z.string().uuid(),
  type: z.nativeEnum(NodeType),
  tenantId: z.string().uuid(),
  label: z.string().min(1).max(256),
  properties: NodePropertiesSchema.default({}),
  metadata: z.object({
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    version: z.number().int().positive(),
    tags: z.array(z.string()).default([]),
  }),
});

export const GraphEdgeSchema = z.object({
  id: z.string().uuid(),
  type: z.nativeEnum(EdgeType),
  sourceId: z.string().uuid(),
  targetId: z.string().uuid(),
  tenantId: z.string().uuid(),
  weight: z.number().min(0).max(1).default(1),
  properties: NodePropertiesSchema.default({}),
  metadata: z.object({
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    callCount: z.number().int().nonnegative().default(0),
    lastCallAt: z.string().datetime().optional(),
    avgLatencyMs: z.number().nonnegative().default(0),
  }),
});

export const TenantSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  tier: z.enum(['free', 'pro', 'enterprise']),
  quotas: z.object({
    maxAgents: z.number().int().positive(),
    maxCallsPerMinute: z.number().int().positive(),
    maxCostPerDay: z.number().positive(),
  }),
  status: z.enum(['active', 'suspended', 'rate_limited']),
  createdAt: z.string().datetime(),
});

export const TelemetryEventSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  agentId: z.string().uuid(),
  eventType: z.enum([
    'llm_call', 'tool_invocation', 'api_request', 'kb_query',
    'agent_spawn', 'agent_terminate', 'error', 'retry',
  ]),
  timestamp: z.string().datetime(),
  duration_ms: z.number().nonnegative(),
  cost: z.number().nonnegative().default(0),
  tokens: z.object({
    input: z.number().int().nonnegative().default(0),
    output: z.number().int().nonnegative().default(0),
  }).optional(),
  sourceNodeId: z.string().uuid(),
  targetNodeId: z.string().uuid().optional(),
  success: z.boolean(),
  errorCode: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

// ─── Type Exports ─────────────────────────────────────────

export type GraphNode = z.infer<typeof GraphNodeSchema>;
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;
export type Tenant = z.infer<typeof TenantSchema>;
export type TelemetryEvent = z.infer<typeof TelemetryEventSchema>;

// ─── Intelligence Types ───────────────────────────────────

export interface GraphSnapshot {
  tenantId: string;
  timestamp: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: { nodeCount: number; edgeCount: number; maxDepth: number; componentCount: number };
}

export interface CostBreakdown {
  tenantId: string;
  agentId: string;
  period: { start: string; end: string };
  totalCost: number;
  byModel: Record<string, number>;
  byTool: Record<string, number>;
  anomalies: CostAnomaly[];
}

export interface CostAnomaly {
  agentId: string;
  metric: string;
  expected: number;
  actual: number;
  deviation: number;
  severity: 'low' | 'medium' | 'high' | 'critical';
  timestamp: string;
}

export interface DetectedLoop {
  id: string;
  path: string[];
  depth: number;
  callCount: number;
  totalCost: number;
  firstDetected: string;
  status: 'active' | 'resolved' | 'suppressed';
}

export interface AbusePattern {
  id: string;
  tenantId: string;
  patternType: 'structural_clone' | 'prompt_injection' | 'resource_exhaustion' | 'data_exfiltration';
  confidence: number;
  evidence: { similarAgentIds: string[]; structuralSimilarity: number; behavioralSignals: string[] };
  severity: 'low' | 'medium' | 'high' | 'critical';
  detectedAt: string;
}

export interface RiskScore {
  entityId: string;
  entityType: 'deployment' | 'agent' | 'service';
  score: number;
  factors: RiskFactor[];
  recommendation: 'proceed' | 'review' | 'block';
  computedAt: string;
}

export interface RiskFactor {
  name: string;
  weight: number;
  score: number;
  description: string;
}

export interface BlastRadius {
  sourceNodeId: string;
  affectedNodes: Array<{
    nodeId: string;
    nodeType: NodeType;
    depth: number;
    impact: 'direct' | 'indirect';
    estimatedDowntimeMs: number;
  }>;
  totalAffected: number;
  criticalPathLength: number;
  estimatedRecoveryMs: number;
}
