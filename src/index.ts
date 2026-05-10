import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { collectDefaultMetrics, register } from 'prom-client';
import pino from 'pino';

import { config } from '../config';
import { graphEngine } from './core/graph/engine';
import { schemaRegistry } from './core/schema/registry';
import { kafkaClient } from './ingestion/kafka/client';
import { tenantIsolation } from './ingestion/tenant/isolation';
import { TelemetryProcessor } from './ingestion/processors/telemetry';
import { runtimeEngine } from './runtime/engine/runtime';
import { runtimeCache } from './runtime/cache/cache';
import { eventStreamServer } from './runtime/streams/events';
import {
  graphRouter,
  intelligenceRouter,
  runtimeRouter,
  tenantRouter,
  healthRouter,
} from './api/routes';
import { requestLogger, errorHandler, rateLimiter, tenantContext } from './api/middleware';

const logger = pino({ name: 'bgi-trident-13agents', level: config.logging.level });

// ─── Application Setup ───────────────────────────────────

async function bootstrap(): Promise<void> {
  logger.info('Starting BGI Trident...');

  // 1. Connect infrastructure
  logger.info('Connecting to Neo4j...');
  await graphEngine.connect();

  logger.info('Initializing graph schema...');
  const constraintCypher = schemaRegistry.generateConstraintCypher();
  const indexCypher = schemaRegistry.generateIndexCypher();
  for (const stmt of [...constraintCypher, ...indexCypher]) {
    try {
      await graphEngine.runCypher(stmt);
    } catch (err) {
      logger.debug({ err, stmt }, 'Schema statement (may already exist)');
    }
  }

  logger.info('Connecting to Kafka...');
  await kafkaClient.connect();

  logger.info('Connecting to Redis...');
  await tenantIsolation.connect();
  await runtimeCache.connect();

  // 2. Start processors
  const telemetryProcessor = new TelemetryProcessor(tenantIsolation);
  await telemetryProcessor.start();

  // 3. Start runtime engine
  await runtimeEngine.start();

  // 4. Start WebSocket event streams
  eventStreamServer.start();

  // 5. Start Express API
  const app = express();

  // Middleware
  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));
  app.use(requestLogger);
  app.use(tenantContext);
  app.use(rateLimiter(200));

  // Routes
  app.use('/api/v1/graph', graphRouter);
  app.use('/api/v1/intelligence', intelligenceRouter);
  app.use('/api/v1/runtime', runtimeRouter);
  app.use('/api/v1/tenants', tenantRouter);
  app.use('/', healthRouter);

  // Prometheus metrics endpoint
  collectDefaultMetrics();
  app.get(config.metrics.path, async (_req, res) => {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  });

  // Error handler
  app.use(errorHandler);

  // Start listening
  const server = app.listen(config.api.port, config.api.host, () => {
    logger.info({
      port: config.api.port,
      host: config.api.host,
      wsPort: config.api.wsPort,
      metricsPort: config.metrics.port,
    }, 'BGI Trident is running');
  });

  // ─── Graceful Shutdown ────────────────────────────

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down...');

    server.close();
    eventStreamServer.stop();
    await runtimeEngine.stop();
    await telemetryProcessor.stop();
    await kafkaClient.disconnect();
    await tenantIsolation.disconnect();
    await runtimeCache.disconnect();
    await graphEngine.disconnect();

    logger.info('Shutdown complete');
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  logger.fatal({ err }, 'Failed to start BGI Trident');
  process.exit(1);
});
