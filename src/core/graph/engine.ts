import neo4j, { Driver, Session } from 'neo4j-driver';
import { v4 as uuidv4 } from 'uuid';
import { EventEmitter } from 'events';
import pino from 'pino';
import {
  GraphNode, GraphEdge, GraphSnapshot, NodeType, EdgeType,
  GraphNodeSchema, GraphEdgeSchema, BlastRadius,
} from '../schema/types';
import { config } from '../../../config';

const logger = pino({ name: 'graph-engine' });

export class GraphEngine extends EventEmitter {
  private driver: Driver | null = null;
  private isConnected = false;

  async connect(): Promise<void> {
    this.driver = neo4j.driver(
      config.neo4j.uri,
      neo4j.auth.basic(config.neo4j.user, config.neo4j.password),
      { maxConnectionPoolSize: 50, connectionAcquisitionTimeout: 30000 }
    );
    await this.driver.verifyConnectivity();
    this.isConnected = true;
    logger.info('Connected to Neo4j');
  }

  async disconnect(): Promise<void> {
    if (this.driver) { await this.driver.close(); this.isConnected = false; }
  }

  private getSession(): Session {
    if (!this.driver || !this.isConnected) throw new Error('GraphEngine not connected');
    return this.driver.session({ database: 'neo4j' });
  }

  // ── Node CRUD ─────────────────────────────────────────

  async createNode(type: NodeType, tenantId: string, label: string, properties: Record<string, unknown> = {}): Promise<GraphNode> {
    const session = this.getSession();
    try {
      const now = new Date().toISOString();
      const node: GraphNode = GraphNodeSchema.parse({
        id: uuidv4(), type, tenantId, label, properties,
        metadata: { createdAt: now, updatedAt: now, version: 1, tags: [] },
      });
      await session.executeWrite(async (tx) => {
        await tx.run(
          `CREATE (n:${type} {id: $id, type: $type, tenantId: $tenantId, label: $label, properties: $properties, createdAt: $createdAt, updatedAt: $updatedAt, version: $version}) RETURN n`,
          { id: node.id, type: node.type, tenantId: node.tenantId, label: node.label, properties: JSON.stringify(node.properties), createdAt: now, updatedAt: now, version: neo4j.int(1) }
        );
      });
      this.emit('node:created', node);
      return node;
    } finally { await session.close(); }
  }

  async getNode(nodeId: string): Promise<GraphNode | null> {
    const session = this.getSession();
    try {
      const result = await session.executeRead((tx) => tx.run('MATCH (n {id: $id}) RETURN n, labels(n) as nodeLabels', { id: nodeId }));
      if (result.records.length === 0) return null;
      return this.recordToNode(result.records[0]);
    } finally { await session.close(); }
  }

  async getNodesByTenant(tenantId: string, type?: NodeType): Promise<GraphNode[]> {
    const session = this.getSession();
    try {
      const typeClause = type ? `:${type}` : '';
      const result = await session.executeRead((tx) => tx.run(`MATCH (n${typeClause} {tenantId: $tenantId}) RETURN n, labels(n) as nodeLabels`, { tenantId }));
      return result.records.map((r) => this.recordToNode(r));
    } finally { await session.close(); }
  }

  async updateNode(nodeId: string, updates: Partial<Pick<GraphNode, 'label' | 'properties'>>): Promise<GraphNode | null> {
    const session = this.getSession();
    try {
      const setClauses: string[] = ['n.updatedAt = $now', 'n.version = n.version + 1'];
      const params: Record<string, unknown> = { id: nodeId, now: new Date().toISOString() };
      if (updates.label) { setClauses.push('n.label = $label'); params.label = updates.label; }
      if (updates.properties) { setClauses.push('n.properties = $properties'); params.properties = JSON.stringify(updates.properties); }
      const result = await session.executeWrite((tx) => tx.run(`MATCH (n {id: $id}) SET ${setClauses.join(', ')} RETURN n, labels(n) as nodeLabels`, params));
      if (result.records.length === 0) return null;
      const node = this.recordToNode(result.records[0]);
      this.emit('node:updated', node);
      return node;
    } finally { await session.close(); }
  }

  async deleteNode(nodeId: string): Promise<boolean> {
    const session = this.getSession();
    try {
      const result = await session.executeWrite((tx) => tx.run('MATCH (n {id: $id}) DETACH DELETE n RETURN count(n) as deleted', { id: nodeId }));
      const deleted = result.records[0]?.get('deleted')?.toNumber() > 0;
      if (deleted) this.emit('node:deleted', nodeId);
      return deleted;
    } finally { await session.close(); }
  }

  // ── Edge CRUD ─────────────────────────────────────────

  async createEdge(type: EdgeType, sourceId: string, targetId: string, tenantId: string, properties: Record<string, unknown> = {}): Promise<GraphEdge> {
    const session = this.getSession();
    try {
      const now = new Date().toISOString();
      const edge: GraphEdge = GraphEdgeSchema.parse({
        id: uuidv4(), type, sourceId, targetId, tenantId, properties,
        metadata: { createdAt: now, updatedAt: now, callCount: 0, avgLatencyMs: 0 },
      });
      await session.executeWrite(async (tx) => {
        await tx.run(
          `MATCH (source {id: $sourceId}), (target {id: $targetId}) CREATE (source)-[r:${type} {id: $id, type: $type, tenantId: $tenantId, weight: $weight, properties: $properties, createdAt: $createdAt, updatedAt: $updatedAt, callCount: $callCount, avgLatencyMs: $avgLatencyMs}]->(target) RETURN r`,
          { id: edge.id, type: edge.type, sourceId, targetId, tenantId, weight: edge.weight, properties: JSON.stringify(edge.properties), createdAt: now, updatedAt: now, callCount: neo4j.int(0), avgLatencyMs: 0 }
        );
      });
      this.emit('edge:created', edge);
      return edge;
    } finally { await session.close(); }
  }

  async incrementEdgeCall(edgeId: string, latencyMs: number): Promise<void> {
    const session = this.getSession();
    try {
      await session.executeWrite((tx) => tx.run(
        `MATCH ()-[r {id: $id}]->() SET r.callCount = r.callCount + 1, r.avgLatencyMs = (r.avgLatencyMs * r.callCount + $latency) / (r.callCount + 1), r.lastCallAt = $now, r.updatedAt = $now`,
        { id: edgeId, latency: latencyMs, now: new Date().toISOString() }
      ));
    } finally { await session.close(); }
  }

  // ── Graph Queries ─────────────────────────────────────

  async getSnapshot(tenantId: string): Promise<GraphSnapshot> {
    const session = this.getSession();
    try {
      const [nodesResult, edgesResult] = await Promise.all([
        session.executeRead((tx) => tx.run('MATCH (n {tenantId: $tenantId}) RETURN n, labels(n) as nodeLabels', { tenantId })),
        session.executeRead((tx) => tx.run('MATCH (a {tenantId: $tenantId})-[r]->(b) RETURN r, a.id as sourceId, b.id as targetId', { tenantId })),
      ]);
      const nodes = nodesResult.records.map((r) => this.recordToNode(r));
      const edges = edgesResult.records.map((r) => this.recordToEdge(r));
      return {
        tenantId, timestamp: new Date().toISOString(), nodes, edges,
        stats: { nodeCount: nodes.length, edgeCount: edges.length, maxDepth: 0, componentCount: 1 },
      };
    } finally { await session.close(); }
  }

  async findPaths(sourceId: string, targetId: string, maxDepth: number = 10): Promise<string[][]> {
    const session = this.getSession();
    try {
      const result = await session.executeRead((tx) => tx.run(
        `MATCH path = shortestPath((a {id: $sourceId})-[*..${maxDepth}]->(b {id: $targetId})) RETURN [node in nodes(path) | node.id] as pathIds`,
        { sourceId, targetId }
      ));
      return result.records.map((r) => r.get('pathIds'));
    } finally { await session.close(); }
  }

  async computeBlastRadius(sourceNodeId: string, maxDepth: number = 5): Promise<BlastRadius> {
    const session = this.getSession();
    try {
      const result = await session.executeRead((tx) => tx.run(
        `MATCH (source {id: $sourceId})
         CALL { WITH source MATCH path = (source)-[:DEPENDS_ON|CALLS|ROUTES_TO*1..${maxDepth}]->(affected)
           RETURN affected, length(path) as depth, CASE WHEN length(path) = 1 THEN 'direct' ELSE 'indirect' END as impact }
         RETURN affected.id as nodeId, affected.type as nodeType, min(depth) as depth, impact ORDER BY depth ASC`,
        { sourceId: sourceNodeId }
      ));
      const affectedNodes = result.records.map((r) => ({
        nodeId: r.get('nodeId'), nodeType: r.get('nodeType') as NodeType,
        depth: r.get('depth').toNumber(), impact: r.get('impact') as 'direct' | 'indirect',
        estimatedDowntimeMs: r.get('depth').toNumber() * 500,
      }));
      return {
        sourceNodeId, affectedNodes, totalAffected: affectedNodes.length,
        criticalPathLength: Math.max(0, ...affectedNodes.map((n) => n.depth)),
        estimatedRecoveryMs: affectedNodes.reduce((sum, n) => sum + n.estimatedDowntimeMs, 0),
      };
    } finally { await session.close(); }
  }

  async bulkCreateNodes(nodes: Omit<GraphNode, 'id' | 'metadata'>[]): Promise<GraphNode[]> {
    const session = this.getSession();
    try {
      const now = new Date().toISOString();
      const created: GraphNode[] = [];
      await session.executeWrite(async (tx) => {
        for (const nodeInput of nodes) {
          const node: GraphNode = GraphNodeSchema.parse({
            ...nodeInput, id: uuidv4(), metadata: { createdAt: now, updatedAt: now, version: 1, tags: [] },
          });
          await tx.run(`CREATE (n:${node.type} {id: $id, type: $type, tenantId: $tenantId, label: $label, properties: $properties, createdAt: $createdAt, updatedAt: $updatedAt, version: $version})`,
            { id: node.id, type: node.type, tenantId: node.tenantId, label: node.label, properties: JSON.stringify(node.properties), createdAt: now, updatedAt: now, version: neo4j.int(1) }
          );
          created.push(node);
        }
      });
      this.emit('nodes:bulkCreated', created.length);
      return created;
    } finally { await session.close(); }
  }

  async runCypher(query: string, params: Record<string, unknown> = {}): Promise<any> {
    const session = this.getSession();
    try { return await session.run(query, params); } finally { await session.close(); }
  }

  // ── Helpers ───────────────────────────────────────────

  private recordToNode(record: any): GraphNode {
    const n = record.get('n').properties;
    return {
      id: n.id, type: n.type as NodeType, tenantId: n.tenantId, label: n.label,
      properties: n.properties ? JSON.parse(n.properties) : {},
      metadata: { createdAt: n.createdAt, updatedAt: n.updatedAt, version: typeof n.version?.toNumber === 'function' ? n.version.toNumber() : n.version, tags: [] },
    };
  }

  private recordToEdge(record: any): GraphEdge {
    const r = record.get('r').properties;
    return {
      id: r.id, type: r.type as EdgeType, sourceId: record.get('sourceId') ?? r.sourceId, targetId: record.get('targetId') ?? r.targetId,
      tenantId: r.tenantId, weight: r.weight ?? 1, properties: r.properties ? JSON.parse(r.properties) : {},
      metadata: { createdAt: r.createdAt, updatedAt: r.updatedAt, callCount: typeof r.callCount?.toNumber === 'function' ? r.callCount.toNumber() : 0, lastCallAt: r.lastCallAt, avgLatencyMs: r.avgLatencyMs ?? 0 },
    };
  }
}

export const graphEngine = new GraphEngine();
