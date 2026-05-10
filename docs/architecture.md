# BGI Trident 13Agents Architecture

## System Overview

BGI Trident 13Agents is a real-time graph reasoning intelligence platform built for AI systems running 1M+ agents. It provides structural visibility into dynamic graphs of LLMs, tools, APIs and knowledge bases.

## Core Design Principles

**Graph as Single Source of Truth.** Every relationship between tenants, agents, LLMs, tools, APIs and infrastructure lives in Neo4j. All intelligence derives from this graph.

**Tenant Isolation by Default.** Every node and edge carries a `tenantId`. Redis-backed rate limiting enforces per-tenant quotas. Cross-tenant edges require explicit `DEPENDS_ON` type.

**Event-Driven Pipeline.** Telemetry flows through Kafka topics with GZIP compression. Raw events are validated, enriched and forwarded to intelligence consumers.

**Layered Intelligence.** Four independent analyzers (cost, loops, abuse, risk) operate on the same graph but produce orthogonal signals. The runtime engine aggregates alerts.

## Data Flow

```
Telemetry Sources
       |
       v
  Kafka (raw) --> TelemetryProcessor --> Kafka (validated)
       |                                      |
       v                                      v
  Tenant Isolation                    Intelligence Engine
  (Redis rate limits)                 - CostAnalyzer
                                      - LoopDetector
                                      - AbuseDetector
                                      - RiskScorer
                                             |
                                             v
                                      RuntimeEngine --> WebSocket Streams
                                             |
                                             v
                                         REST API
```

## Graph Schema

Nine node types form the vocabulary:

- TENANT: top-level ownership boundary
- AGENT: autonomous AI entity within a tenant
- LLM: language model endpoint (Claude, GPT, etc.)
- TOOL: callable function or integration
- API_ENDPOINT: external API surface
- KNOWLEDGE_BASE: RAG data source
- SERVICE: infrastructure service
- DEPLOYMENT: versioned release artifact
- INFRASTRUCTURE: IaC-managed cloud resource

Nine edge types describe relationships: OWNS, CALLS, DEPENDS_ON, ROUTES_TO, READS_FROM, WRITES_TO, DEPLOYED_ON, GOVERNED_BY, SIMILAR_TO.

## Intelligence Algorithms

### Cost Analysis
Uses 5-minute sliding windows with exponential moving average for baseline. Anomaly detection fires when cost exceeds `mean + N * stddev` (configurable via COST_ANOMALY_STDDEV). Graph-aware cost propagation attributes downstream costs with depth decay.

### Loop Detection
Dual approach: (1) real-time call chain tracking with visit-index cycle detection, (2) graph-based structural DFS for persistent cycles. Retry storm detection uses sliding windows to identify burst patterns.

### Abuse Detection
Computes graph fingerprints (node/edge type distribution, depth, fanout) per agent. Cosine similarity between fingerprints identifies structural clones. Resource exhaustion detection flags agents exceeding call count thresholds.

### Risk Scoring
Five weighted factors: blast radius (0.3), active loops (0.25), dependency depth (0.15), cost anomaly (0.15), single-point-of-failure (0.15). Scores cached for 60s. Outputs proceed/review/block recommendation.

## Use Case Adapters

### Service Dependency Graph
Maps all service connections, identifies critical paths via longest-chain queries, flags SPOFs (services with 5+ dependents). Failure simulation computes blast radius and affected tenants.

### Risk-Aware CI/CD
Evaluates deployment requests against 6 gate checks: blast radius, cycle introduction, deployment window, dependency health, change size, and overall risk score. Produces approved/needs_review/blocked decision.

### IaC Governance
Parses Terraform plans, runs policy engine (no public storage, encrypted DBs, deletion protection, least-privilege IAM). Graph-diffing shows impact of infrastructure changes.

## API Surface

All routes under `/api/v1/` with JWT authentication and role-based authorization (admin, operator, viewer).

- `GET /health` and `GET /ready` - health checks
- `GET /api/v1/graph/snapshot/:tenantId` - full graph snapshot
- `POST /api/v1/graph/nodes` - create node
- `GET /api/v1/graph/blast-radius/:nodeId` - blast radius computation
- `GET /api/v1/intelligence/cost/:tenantId` - tenant cost analysis
- `GET /api/v1/intelligence/loops/:tenantId` - loop detection
- `GET /api/v1/intelligence/risk/:entityId` - risk scoring
- `GET /api/v1/intelligence/abuse/:tenantId` - abuse patterns
- `GET /api/v1/runtime/alerts` - active alerts
- WebSocket on port 3001 for real-time event streams
