import { EachMessagePayload } from 'kafkajs';
import pino from 'pino';
import { v4 as uuidv4 } from 'uuid';
import { TelemetryEvent, TelemetryEventSchema, EdgeType } from '../../core/schema/types';
import { graphEngine } from '../../core/graph/engine';
import { kafkaClient, TOPICS } from '../kafka/client';
import { TenantIsolation } from '../tenant/isolation';

const logger = pino({ name: 'telemetry-processor' });

export class TelemetryProcessor {
  private tenantIsolation: TenantIsolation;
  private batchBuffer: TelemetryEvent[] = [];
  private batchSize = 100;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(tenantIsolation: TenantIsolation) { this.tenantIsolation = tenantIsolation; }

  async start(): Promise<void> {
    await kafkaClient.subscribe('trident-telemetry-processors', [TOPICS.TELEMETRY_RAW], this.handleMessage.bind(this));
    this.flushTimer = setInterval(() => this.flushBatch(), 1000);
    logger.info('Telemetry processor started');
  }

  async stop(): Promise<void> { if (this.flushTimer) clearInterval(this.flushTimer); await this.flushBatch(); }

  private async handleMessage(payload: EachMessagePayload): Promise<void> {
    if (!payload.message.value) return;
    const parsed = TelemetryEventSchema.safeParse(JSON.parse(payload.message.value.toString()));
    if (!parsed.success) { logger.warn({ errors: parsed.error.issues }, 'Invalid telemetry event'); return; }
    const event = parsed.data;
    if (!await this.tenantIsolation.isAllowed(event.tenantId)) return;
    await this.tenantIsolation.trackEvent(event.tenantId, event);
    this.batchBuffer.push(event);
    if (this.batchBuffer.length >= this.batchSize) await this.flushBatch();
  }

  private async flushBatch(): Promise<void> {
    if (this.batchBuffer.length === 0) return;
    const batch = [...this.batchBuffer];
    this.batchBuffer = [];
    for (const event of batch) {
      try { await this.processEvent(event); } catch (err) { logger.error({ err, eventId: event.id }, 'Failed to process event'); }
    }
  }

  private async processEvent(event: TelemetryEvent): Promise<void> {
    switch (event.eventType) {
      case 'llm_call': case 'tool_invocation': case 'api_request': case 'kb_query':
        if (event.targetNodeId) {
          try {
            const result = await graphEngine.runCypher('MATCH (a {id: $s})-[r]->(b {id: $t}) RETURN r.id as edgeId LIMIT 1', { s: event.sourceNodeId, t: event.targetNodeId });
            if (result.records.length > 0) { await graphEngine.incrementEdgeCall(result.records[0].get('edgeId'), event.duration_ms); }
            else { const edgeType = event.eventType === 'kb_query' ? EdgeType.READS_FROM : event.eventType === 'api_request' ? EdgeType.ROUTES_TO : EdgeType.CALLS; await graphEngine.createEdge(edgeType, event.sourceNodeId, event.targetNodeId, event.tenantId); }
          } catch { /* nodes might not exist yet */ }
        }
        break;
      case 'retry': case 'error':
        await kafkaClient.produce(TOPICS.INTELLIGENCE_ALERTS, [{ key: event.tenantId, value: JSON.stringify({ type: event.eventType === 'retry' ? 'retry_pattern' : 'error_pattern', event, timestamp: new Date().toISOString() }) }]);
        break;
    }
    if (event.cost > 0) await kafkaClient.produce(TOPICS.COST_EVENTS, [{ key: `${event.tenantId}:${event.agentId}`, value: JSON.stringify(event) }]);
  }
}
