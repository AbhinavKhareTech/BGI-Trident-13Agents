# CLAUDE.md - BGI Trident 13Agents Ownership Matrix

## IRONCLAD RULE: Never edit another agent's files.

## Agent Assignments

### Agent 1 - Orchestrator
- **Owns**: `scripts/`, `.github/`, `CLAUDE.md`, `README.md`, `config/`
- **Reads**: Everything
- **Writes**: Only owned paths
- **Role**: Creates issues, coordinates merges, validates cross-agent consistency

### Agents 2-3 - Graph Core (SINGLE SOURCE OF TRUTH)
- **Owns**: `src/core/`
- **Reads**: `config/`
- **Writes**: Only `src/core/`
- **Role**: Graph schema, Neo4j operations, event bus, graph mutations
- **CRITICAL**: All other agents consume Graph Core as a dependency. Never bypass.

### Agents 4-5 - Telemetry Ingestion
- **Owns**: `src/ingestion/`
- **Reads**: `src/core/schema/`, `config/`
- **Writes**: Only `src/ingestion/`
- **Role**: Kafka consumers, telemetry collectors, data parsers, tenant isolation

### Agents 6-7 - Intelligence
- **Owns**: `src/intelligence/`
- **Reads**: `src/core/`, `src/ingestion/parsers/`
- **Writes**: Only `src/intelligence/`
- **Role**: Cost attribution, risk scoring, abuse detection, loop detection algorithms

### Agent 8 - Real-Time Runtime
- **Owns**: `src/runtime/`
- **Reads**: `src/core/`, `src/intelligence/`, `config/`
- **Writes**: Only `src/runtime/`
- **Role**: Event loop, cache layer, pub/sub, real-time graph updates

### Agent 9 - API Layer
- **Owns**: `src/api/`
- **Reads**: `src/core/schema/`, `src/intelligence/`, `src/runtime/`
- **Writes**: Only `src/api/`
- **Role**: FastAPI routes, auth middleware, request/response schemas

### Agents 10-12 - Use Case Adapters
- **Owns**: `src/adapters/`
- **Reads**: `src/core/`, `src/intelligence/`, `src/api/schemas/`
- **Writes**: Only `src/adapters/`
- **Role**: Service dependency, CI/CD risk gates, IaC governance adapters

### Agent 13 - Testing + Chaos Engineering
- **Owns**: `src/testing/`, `tests/`
- **Reads**: Everything
- **Writes**: Only `src/testing/`, `tests/`
- **Role**: Chaos tests, synthetic load, fixture generation, integration tests

## Conflict Resolution Protocol

1. **Before editing**: `git pull --rebase origin main`
2. **Before PR**: Run `python -m pytest tests/ -x` locally
3. **Graph Core changes**: Require review from Agents 6-7 and Agent 8
4. **Schema changes**: Require review from ALL downstream agents
5. **If conflict detected**: Stop. Rebase. Re-validate. Never force-push.

## Branch Naming Convention

```
agent-{NUMBER}-{MODULE}/{description}
```

Examples:
- `agent-02-graph/add-tenant-node-type`
- `agent-06-intelligence/cost-attribution-algo`
- `agent-13-testing/chaos-loop-scenario`
