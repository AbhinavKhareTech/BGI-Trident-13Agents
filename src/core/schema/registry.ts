import { EventEmitter } from 'events';
import { NodeType, EdgeType } from './types';

interface SchemaVersion {
  version: number;
  nodeTypes: Set<NodeType>;
  edgeTypes: Set<EdgeType>;
  constraints: SchemaConstraint[];
  indexes: SchemaIndex[];
  migratedAt: string;
}

interface SchemaConstraint {
  name: string;
  type: 'unique' | 'exists' | 'node_key';
  target: NodeType | EdgeType;
  properties: string[];
}

interface SchemaIndex {
  name: string;
  target: NodeType | EdgeType;
  properties: string[];
  type: 'btree' | 'fulltext' | 'composite';
}

interface SchemaMigration {
  fromVersion: number;
  toVersion: number;
  up: () => Promise<string[]>;
  down: () => Promise<string[]>;
  description: string;
}

export class SchemaRegistry extends EventEmitter {
  private versions: Map<number, SchemaVersion> = new Map();
  private migrations: Map<string, SchemaMigration> = new Map();
  private currentVersion: number = 0;

  constructor() {
    super();
    this.registerBaseSchema();
  }

  private registerBaseSchema(): void {
    this.versions.set(1, {
      version: 1,
      nodeTypes: new Set(Object.values(NodeType)),
      edgeTypes: new Set(Object.values(EdgeType)),
      constraints: [
        { name: 'unique_node_id', type: 'unique', target: NodeType.AGENT, properties: ['id'] },
        { name: 'unique_tenant_id', type: 'unique', target: NodeType.TENANT, properties: ['id'] },
        { name: 'node_key_agent', type: 'node_key', target: NodeType.AGENT, properties: ['id', 'tenantId'] },
      ],
      indexes: [
        { name: 'idx_agent_tenant', target: NodeType.AGENT, properties: ['tenantId'], type: 'btree' },
        { name: 'idx_agent_label', target: NodeType.AGENT, properties: ['label'], type: 'fulltext' },
        { name: 'idx_service_name', target: NodeType.SERVICE, properties: ['label'], type: 'btree' },
      ],
      migratedAt: new Date().toISOString(),
    });
    this.currentVersion = 1;
  }

  getCurrentVersion(): number { return this.currentVersion; }
  getSchema(version?: number): SchemaVersion | undefined { return this.versions.get(version ?? this.currentVersion); }

  registerMigration(migration: SchemaMigration): void {
    this.migrations.set(`${migration.fromVersion}->${migration.toVersion}`, migration);
  }

  async migrate(targetVersion: number): Promise<string[]> {
    const allStatements: string[] = [];
    if (targetVersion === this.currentVersion) return allStatements;
    if (targetVersion < this.currentVersion) throw new Error('Downgrade migrations not supported');

    let current = this.currentVersion;
    while (current < targetVersion) {
      const key = `${current}->${current + 1}`;
      const migration = this.migrations.get(key);
      if (!migration) throw new Error(`No migration found: ${key}`);
      allStatements.push(...await migration.up());
      current++;
      this.emit('migration', { from: current - 1, to: current, description: migration.description });
    }
    this.currentVersion = targetVersion;
    return allStatements;
  }

  generateConstraintCypher(): string[] {
    const schema = this.getSchema();
    if (!schema) return [];
    return schema.constraints.map((c) => {
      switch (c.type) {
        case 'unique': return `CREATE CONSTRAINT ${c.name} IF NOT EXISTS FOR (n:${c.target}) REQUIRE n.${c.properties[0]} IS UNIQUE`;
        case 'exists': return `CREATE CONSTRAINT ${c.name} IF NOT EXISTS FOR (n:${c.target}) REQUIRE n.${c.properties[0]} IS NOT NULL`;
        case 'node_key': return `CREATE CONSTRAINT ${c.name} IF NOT EXISTS FOR (n:${c.target}) REQUIRE (${c.properties.map((p) => `n.${p}`).join(', ')}) IS NODE KEY`;
        default: throw new Error(`Unknown constraint type: ${c.type}`);
      }
    });
  }

  generateIndexCypher(): string[] {
    const schema = this.getSchema();
    if (!schema) return [];
    return schema.indexes.map((idx) => {
      if (idx.type === 'fulltext') {
        return `CREATE FULLTEXT INDEX ${idx.name} IF NOT EXISTS FOR (n:${idx.target}) ON EACH [${idx.properties.map((p) => `n.${p}`).join(', ')}]`;
      }
      return `CREATE INDEX ${idx.name} IF NOT EXISTS FOR (n:${idx.target}) ON (${idx.properties.map((p) => `n.${p}`).join(', ')})`;
    });
  }

  validateNodeType(type: string): type is NodeType {
    const schema = this.getSchema();
    return schema ? schema.nodeTypes.has(type as NodeType) : false;
  }

  validateEdgeType(type: string): type is EdgeType {
    const schema = this.getSchema();
    return schema ? schema.edgeTypes.has(type as EdgeType) : false;
  }
}

export const schemaRegistry = new SchemaRegistry();
