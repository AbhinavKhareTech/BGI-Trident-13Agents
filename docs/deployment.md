# Deployment Guide

## Prerequisites

- Node.js >= 20
- Docker and Docker Compose
- 16+ CPU cores, 32GB+ RAM recommended for production

## Local Development

```bash
# Clone and install
git clone <repo-url> && cd bgi-trident-13agents
npm install
cp .env.example .env

# Start infrastructure
docker-compose up -d

# Apply schema
npm run migrate

# Run development server
npm run dev
```

## Production Deployment

### Infrastructure Sizing

| Component | Minimum | Recommended |
|-----------|---------|-------------|
| Neo4j | 4 cores, 8GB RAM | 8 cores, 32GB RAM |
| Kafka | 3 brokers, 4GB each | 5 brokers, 8GB each |
| Redis | 2GB RAM | 8GB RAM, cluster mode |
| App servers | 2 instances | 4+ instances behind LB |

### Environment Variables

All config is via environment variables (see `.env.example`). Critical production settings:

- `JWT_SECRET`: Use a strong random secret (64+ chars)
- `NEO4J_PASSWORD`: Use a strong password
- `NODE_ENV`: Set to `production`
- `LOG_LEVEL`: Set to `warn` for production

### Health Checks

- `GET /health` returns component status
- `GET /ready` verifies Neo4j connectivity
- `GET /metrics` exposes Prometheus metrics

### Monitoring

Prometheus metrics exposed at `/metrics` (configurable via METRICS_PATH):
- `http_requests_total` (method, path, status)
- `http_request_duration_seconds` (method, path)
- Default Node.js metrics (memory, event loop, GC)

### WebSocket Connections

WebSocket server runs on `WS_PORT` (default 3001). Clients subscribe to channels: alerts, graph_updates, cost_events, loop_detections, abuse_patterns.

## Testing

```bash
npm test                  # Unit tests
npm run test:chaos        # Chaos engineering tests
npm run test:integration  # Integration tests (requires infra)
npm run validate:graph -- --tenant <id>  # Graph validation
```
