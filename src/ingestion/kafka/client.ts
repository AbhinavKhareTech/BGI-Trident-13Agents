import { Kafka, Producer, Consumer, EachMessagePayload, CompressionTypes } from 'kafkajs';
import pino from 'pino';
import { config } from '../../../config';
import { TelemetryEvent } from '../../core/schema/types';

const logger = pino({ name: 'kafka-client' });

export const TOPICS = {
  TELEMETRY_RAW: 'trident.telemetry.raw',
  TELEMETRY_VALIDATED: 'trident.telemetry.validated',
  TELEMETRY_DLQ: 'trident.telemetry.dlq',
  GRAPH_UPDATES: 'trident.graph.updates',
  INTELLIGENCE_ALERTS: 'trident.intelligence.alerts',
  COST_EVENTS: 'trident.cost.events',
  ABUSE_ALERTS: 'trident.abuse.alerts',
} as const;

export class KafkaClient {
  private kafka: Kafka;
  private producer: Producer | null = null;
  private consumers: Map<string, Consumer> = new Map();
  private isConnected = false;

  constructor() {
    this.kafka = new Kafka({ clientId: config.kafka.clientId, brokers: config.kafka.brokers, retry: { initialRetryTime: 100, retries: 8 } });
  }

  async connect(): Promise<void> {
    this.producer = this.kafka.producer({ allowAutoTopicCreation: true });
    await this.producer.connect();
    this.isConnected = true;
    logger.info('Kafka producer connected');
  }

  async disconnect(): Promise<void> {
    if (this.producer) await this.producer.disconnect();
    for (const [, consumer] of this.consumers) await consumer.disconnect();
    this.consumers.clear();
    this.isConnected = false;
  }

  async produce(topic: string, messages: Array<{ key: string; value: string; headers?: Record<string, string> }>): Promise<void> {
    if (!this.producer || !this.isConnected) throw new Error('Kafka producer not connected');
    await this.producer.send({ topic, compression: CompressionTypes.GZIP, messages: messages.map((m) => ({ ...m, timestamp: Date.now().toString() })) });
  }

  async produceEvent(event: TelemetryEvent): Promise<void> {
    await this.produce(TOPICS.TELEMETRY_RAW, [{ key: `${event.tenantId}:${event.agentId}`, value: JSON.stringify(event), headers: { eventType: event.eventType, tenantId: event.tenantId } }]);
  }

  async produceBatch(events: TelemetryEvent[]): Promise<void> {
    if (!this.producer || !this.isConnected) throw new Error('Kafka producer not connected');
    const byTenant = new Map<string, TelemetryEvent[]>();
    for (const event of events) { const arr = byTenant.get(event.tenantId) ?? []; arr.push(event); byTenant.set(event.tenantId, arr); }
    const topicMessages = [...byTenant.entries()].map(([tenantId, tenantEvents]) => ({
      topic: TOPICS.TELEMETRY_RAW,
      messages: tenantEvents.map((e) => ({ key: `${tenantId}:${e.agentId}`, value: JSON.stringify(e), headers: { eventType: e.eventType, tenantId }, timestamp: Date.now().toString() })),
    }));
    await this.producer.sendBatch({ topicMessages });
  }

  async subscribe(groupId: string, topics: string[], handler: (payload: EachMessagePayload) => Promise<void>): Promise<Consumer> {
    const consumer = this.kafka.consumer({ groupId, sessionTimeout: 30000, heartbeatInterval: 3000 });
    await consumer.connect();
    for (const topic of topics) await consumer.subscribe({ topic, fromBeginning: false });
    await consumer.run({
      eachMessage: async (payload) => {
        try { await handler(payload); }
        catch (err) {
          logger.error({ err, topic: payload.topic }, 'Message processing error');
          await this.produce(TOPICS.TELEMETRY_DLQ, [{ key: payload.message.key?.toString() ?? 'unknown', value: payload.message.value?.toString() ?? '', headers: { originalTopic: payload.topic, error: (err as Error).message } }]);
        }
      },
    });
    this.consumers.set(groupId, consumer);
    return consumer;
  }
}

export const kafkaClient = new KafkaClient();
