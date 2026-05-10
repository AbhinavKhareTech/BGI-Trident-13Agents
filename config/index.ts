import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const ConfigSchema = z.object({
  neo4j: z.object({
    uri: z.string().default('bolt://localhost:7687'),
    user: z.string().default('neo4j'),
    password: z.string().default('trident_secret'),
  }),
  kafka: z.object({
    brokers: z.array(z.string()).default(['localhost:9092']),
    clientId: z.string().default('bgi-trident-13agents'),
    groupId: z.string().default('trident-consumers'),
  }),
  redis: z.object({
    url: z.string().default('redis://localhost:6379'),
  }),
  api: z.object({
    port: z.number().default(3000),
    host: z.string().default('0.0.0.0'),
    wsPort: z.number().default(3001),
  }),
  auth: z.object({
    jwtSecret: z.string().default('change-me-in-production'),
    jwtExpiry: z.string().default('24h'),
  }),
  logging: z.object({
    level: z.string().default('info'),
    nodeEnv: z.string().default('development'),
  }),
  metrics: z.object({
    port: z.number().default(9090),
    path: z.string().default('/metrics'),
  }),
  intelligence: z.object({
    costAnomalyStddev: z.number().default(2.5),
    loopDetectionDepth: z.number().default(10),
    abuseSimilarityThreshold: z.number().default(0.85),
    riskScoreCritical: z.number().default(0.9),
  }),
});

export type Config = z.infer<typeof ConfigSchema>;

function loadConfig(): Config {
  const raw = {
    neo4j: {
      uri: process.env.NEO4J_URI,
      user: process.env.NEO4J_USER,
      password: process.env.NEO4J_PASSWORD,
    },
    kafka: {
      brokers: process.env.KAFKA_BROKERS?.split(','),
      clientId: process.env.KAFKA_CLIENT_ID,
      groupId: process.env.KAFKA_GROUP_ID,
    },
    redis: { url: process.env.REDIS_URL },
    api: {
      port: process.env.API_PORT ? parseInt(process.env.API_PORT) : undefined,
      host: process.env.API_HOST,
      wsPort: process.env.WS_PORT ? parseInt(process.env.WS_PORT) : undefined,
    },
    auth: {
      jwtSecret: process.env.JWT_SECRET,
      jwtExpiry: process.env.JWT_EXPIRY,
    },
    logging: {
      level: process.env.LOG_LEVEL,
      nodeEnv: process.env.NODE_ENV,
    },
    metrics: {
      port: process.env.METRICS_PORT ? parseInt(process.env.METRICS_PORT) : undefined,
      path: process.env.METRICS_PATH,
    },
    intelligence: {
      costAnomalyStddev: process.env.COST_ANOMALY_STDDEV ? parseFloat(process.env.COST_ANOMALY_STDDEV) : undefined,
      loopDetectionDepth: process.env.LOOP_DETECTION_DEPTH ? parseInt(process.env.LOOP_DETECTION_DEPTH) : undefined,
      abuseSimilarityThreshold: process.env.ABUSE_SIMILARITY_THRESHOLD ? parseFloat(process.env.ABUSE_SIMILARITY_THRESHOLD) : undefined,
      riskScoreCritical: process.env.RISK_SCORE_CRITICAL ? parseFloat(process.env.RISK_SCORE_CRITICAL) : undefined,
    },
  };
  return ConfigSchema.parse(raw);
}

export const config = loadConfig();
