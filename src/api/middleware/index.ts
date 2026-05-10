import { Request, Response, NextFunction } from 'express';
import pino from 'pino';
import { Counter, Histogram } from 'prom-client';

const logger = pino({ name: 'api-middleware' });

const httpRequestsTotal = new Counter({ name: 'http_requests_total', help: 'Total HTTP requests', labelNames: ['method', 'path', 'status'] });
const httpRequestDuration = new Histogram({ name: 'http_request_duration_seconds', help: 'HTTP request duration', labelNames: ['method', 'path'], buckets: [0.01, 0.05, 0.1, 0.5, 1, 5] });

export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    const path = req.route?.path ?? req.path;
    httpRequestsTotal.inc({ method: req.method, path, status: res.statusCode.toString() });
    httpRequestDuration.observe({ method: req.method, path }, duration / 1000);
    logger.info({ method: req.method, path: req.path, status: res.statusCode, duration_ms: duration, tenantId: req.auth?.tenantId });
  });
  next();
}

export function errorHandler(err: Error, _req: Request, res: Response, _next: NextFunction): void {
  logger.error({ err }, 'Unhandled error');
  res.status(500).json({ error: 'Internal server error', message: process.env.NODE_ENV === 'development' ? err.message : undefined });
}

const requestCounts = new Map<string, { count: number; resetAt: number }>();
export function rateLimiter(maxRequests: number = 100, windowMs: number = 60000) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.auth?.tenantId ?? req.ip ?? 'anonymous';
    const now = Date.now();
    let entry = requestCounts.get(key);
    if (!entry || entry.resetAt < now) { entry = { count: 0, resetAt: now + windowMs }; requestCounts.set(key, entry); }
    entry.count++;
    if (entry.count > maxRequests) { res.status(429).json({ error: 'Rate limit exceeded', retryAfter: Math.ceil((entry.resetAt - now) / 1000) }); return; }
    res.setHeader('X-RateLimit-Limit', maxRequests);
    res.setHeader('X-RateLimit-Remaining', maxRequests - entry.count);
    next();
  };
}

export function tenantContext(req: Request, _res: Response, next: NextFunction): void {
  const tenantId = req.auth?.tenantId ?? req.headers['x-tenant-id'] as string;
  if (tenantId) req.auth = req.auth ?? { tenantId, role: 'viewer', sub: 'anonymous' };
  next();
}
