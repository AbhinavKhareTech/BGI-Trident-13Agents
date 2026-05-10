import pino from 'pino';
import { GraphNode, GraphEdge, NodeType, EdgeType, GraphNodeSchema, GraphEdgeSchema } from '../schema/types';
import { schemaRegistry } from '../schema/registry';

const logger = pino({ name: 'graph-validation' });

export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
  warnings: ValidationWarning[];
  timestamp: string;
  duration_ms: number;
}

export interface ValidationError {
  code: string;
  message: string;
  entity: { type: 'node' | 'edge'; id: string };
  severity: 'error' | 'critical';
}

export interface ValidationWarning {
  code: string;
  message: string;
  entity: { type: 'node' | 'edge'; id: string };
}

type NodeValidator = (node: GraphNode, ctx: ValidationContext) => ValidationError[];
type EdgeValidator = (edge: GraphEdge, ctx: ValidationContext) => ValidationError[];
type GraphValidator = (ctx: ValidationContext) => ValidationError[];

interface ValidationContext {
  nodes: Map<string, GraphNode>;
  edges: Map<string, GraphEdge>;
  adjacency: Map<string, Set<string>>;
  reverseAdjacency: Map<string, Set<string>>;
}

export class GraphValidationPipeline {
  private nodeValidators: NodeValidator[] = [];
  private edgeValidators: EdgeValidator[] = [];
  private graphValidators: GraphValidator[] = [];

  constructor() {
    // Node validators
    this.nodeValidators.push(this.validateNodeSchema, this.validateNodeType, this.validateTenantIsolation);
    // Edge validators
    this.edgeValidators.push(this.validateEdgeSchema, this.validateEdgeEndpoints, this.validateEdgeType);
    // Graph validators
    this.graphValidators.push(this.validateNoCycles, this.validateConnectivity, this.validateTenantBoundaries);
  }

  async validate(nodes: GraphNode[], edges: GraphEdge[]): Promise<ValidationResult> {
    const start = Date.now();
    const errors: ValidationError[] = [];
    const warnings: ValidationWarning[] = [];
    const ctx = this.buildContext(nodes, edges);

    for (const node of nodes) { for (const v of this.nodeValidators) errors.push(...v(node, ctx)); }
    for (const edge of edges) { for (const v of this.edgeValidators) errors.push(...v(edge, ctx)); }
    for (const v of this.graphValidators) errors.push(...v(ctx));

    // Orphan warnings
    for (const [nodeId, node] of ctx.nodes) {
      const hasIn = ctx.reverseAdjacency.get(nodeId)?.size ?? 0;
      const hasOut = ctx.adjacency.get(nodeId)?.size ?? 0;
      if (hasIn === 0 && hasOut === 0 && node.type !== NodeType.TENANT) {
        warnings.push({ code: 'ORPHAN_NODE', message: `Node ${nodeId} (${node.label}) has no connections`, entity: { type: 'node', id: nodeId } });
      }
    }

    return { valid: errors.filter((e) => e.severity === 'critical').length === 0, errors, warnings, timestamp: new Date().toISOString(), duration_ms: Date.now() - start };
  }

  private buildContext(nodes: GraphNode[], edges: GraphEdge[]): ValidationContext {
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const edgeMap = new Map(edges.map((e) => [e.id, e]));
    const adjacency = new Map<string, Set<string>>();
    const reverseAdjacency = new Map<string, Set<string>>();
    for (const node of nodes) { adjacency.set(node.id, new Set()); reverseAdjacency.set(node.id, new Set()); }
    for (const edge of edges) { adjacency.get(edge.sourceId)?.add(edge.targetId); reverseAdjacency.get(edge.targetId)?.add(edge.sourceId); }
    return { nodes: nodeMap, edges: edgeMap, adjacency, reverseAdjacency };
  }

  private validateNodeSchema(node: GraphNode): ValidationError[] {
    const result = GraphNodeSchema.safeParse(node);
    if (!result.success) return result.error.issues.map((i) => ({ code: 'INVALID_NODE_SCHEMA', message: `Node ${node.id}: ${i.path.join('.')} - ${i.message}`, entity: { type: 'node' as const, id: node.id }, severity: 'critical' as const }));
    return [];
  }
  private validateNodeType(node: GraphNode): ValidationError[] {
    if (!schemaRegistry.validateNodeType(node.type)) return [{ code: 'UNKNOWN_NODE_TYPE', message: `Node ${node.id} has unknown type: ${node.type}`, entity: { type: 'node', id: node.id }, severity: 'critical' }];
    return [];
  }
  private validateTenantIsolation(node: GraphNode): ValidationError[] {
    if (!node.tenantId) return [{ code: 'MISSING_TENANT', message: `Node ${node.id} has no tenantId`, entity: { type: 'node', id: node.id }, severity: 'critical' }];
    return [];
  }
  private validateEdgeSchema(edge: GraphEdge): ValidationError[] {
    const result = GraphEdgeSchema.safeParse(edge);
    if (!result.success) return result.error.issues.map((i) => ({ code: 'INVALID_EDGE_SCHEMA', message: `Edge ${edge.id}: ${i.path.join('.')} - ${i.message}`, entity: { type: 'edge' as const, id: edge.id }, severity: 'critical' as const }));
    return [];
  }
  private validateEdgeEndpoints(edge: GraphEdge, ctx: ValidationContext): ValidationError[] {
    const errors: ValidationError[] = [];
    if (!ctx.nodes.has(edge.sourceId)) errors.push({ code: 'DANGLING_EDGE_SOURCE', message: `Edge ${edge.id} references non-existent source: ${edge.sourceId}`, entity: { type: 'edge', id: edge.id }, severity: 'critical' });
    if (edge.targetId && !ctx.nodes.has(edge.targetId)) errors.push({ code: 'DANGLING_EDGE_TARGET', message: `Edge ${edge.id} references non-existent target: ${edge.targetId}`, entity: { type: 'edge', id: edge.id }, severity: 'critical' });
    return errors;
  }
  private validateEdgeType(edge: GraphEdge): ValidationError[] {
    if (!schemaRegistry.validateEdgeType(edge.type)) return [{ code: 'UNKNOWN_EDGE_TYPE', message: `Edge ${edge.id} has unknown type: ${edge.type}`, entity: { type: 'edge', id: edge.id }, severity: 'critical' }];
    return [];
  }

  private validateNoCycles(ctx: ValidationContext): ValidationError[] {
    const errors: ValidationError[] = [];
    const visited = new Set<string>();
    const stack = new Set<string>();
    function dfs(nodeId: string, path: string[]): void {
      visited.add(nodeId); stack.add(nodeId);
      for (const neighbor of ctx.adjacency.get(nodeId) ?? []) {
        if (!visited.has(neighbor)) { dfs(neighbor, [...path, neighbor]); }
        else if (stack.has(neighbor)) {
          const cycleStart = path.indexOf(neighbor);
          errors.push({ code: 'CYCLE_DETECTED', message: `Cycle: ${path.slice(cycleStart).join(' -> ')} -> ${neighbor}`, entity: { type: 'node', id: neighbor }, severity: 'error' });
        }
      }
      stack.delete(nodeId);
    }
    for (const nodeId of ctx.nodes.keys()) { if (!visited.has(nodeId)) dfs(nodeId, [nodeId]); }
    return errors;
  }

  private validateConnectivity(ctx: ValidationContext): ValidationError[] {
    if (ctx.nodes.size === 0) return [];
    const visited = new Set<string>();
    const queue = [ctx.nodes.keys().next().value as string];
    visited.add(queue[0]);
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const neighbor of [...(ctx.adjacency.get(current) ?? []), ...(ctx.reverseAdjacency.get(current) ?? [])]) {
        if (!visited.has(neighbor)) { visited.add(neighbor); queue.push(neighbor); }
      }
    }
    if (visited.size < ctx.nodes.size) return [{ code: 'DISCONNECTED_GRAPH', message: `Graph has ${ctx.nodes.size - visited.size} unreachable nodes`, entity: { type: 'node', id: 'graph' }, severity: 'error' }];
    return [];
  }

  private validateTenantBoundaries(ctx: ValidationContext): ValidationError[] {
    const errors: ValidationError[] = [];
    for (const [, edge] of ctx.edges) {
      const source = ctx.nodes.get(edge.sourceId);
      const target = ctx.nodes.get(edge.targetId);
      if (source && target && source.tenantId !== target.tenantId && edge.type !== EdgeType.DEPENDS_ON) {
        errors.push({ code: 'TENANT_BOUNDARY_VIOLATION', message: `Edge ${edge.id} crosses tenant boundary with type ${edge.type}`, entity: { type: 'edge', id: edge.id }, severity: 'critical' });
      }
    }
    return errors;
  }

  addNodeValidator(v: NodeValidator): void { this.nodeValidators.push(v); }
  addEdgeValidator(v: EdgeValidator): void { this.edgeValidators.push(v); }
  addGraphValidator(v: GraphValidator): void { this.graphValidators.push(v); }
}

export const validationPipeline = new GraphValidationPipeline();
