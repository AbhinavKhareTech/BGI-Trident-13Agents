# BGI Trident 13Agents

**Real-time graph reasoning intelligence for million-agent AI platforms, built with 13 parallel Claude Code agents.**

BGI Trident provides live structural visibility into large-scale AI agent platforms: exact tenant/agent cost attribution, retry-loop detection, abuse pattern spotting and blast radius analysis.

## Architecture

```
┌─────────────────────────────────────────────────────┐
│                    API Layer (9)                     │
├──────────┬──────────┬──────────┬────────────────────┤
│ Service  │ CI/CD    │ IaC      │  Use Case          │
│ Dep Graph│ Risk-Aw. │ Govern.  │  Adapters (10-12)  │
├──────────┴──────────┴──────────┴────────────────────┤
│           Intelligence Engine (6-7)                  │
│  ┌──────┐ ┌──────┐ ┌────────┐ ┌───────────────┐    │
│  │ Cost │ │ Risk │ │ Abuse  │ │ Loop Detection│    │
│  └──────┘ └──────┘ └────────┘ └───────────────┘    │
├─────────────────────────────────────────────────────┤
│           Real-Time Runtime (8)                      │
│  ┌────────┐ ┌───────┐ ┌────────┐                   │
│  │ Engine │ │ Cache │ │ PubSub │                   │
│  └────────┘ └───────┘ └────────┘                   │
├─────────────────────────────────────────────────────┤
│           Graph Core (2-3)                           │
│  ┌────────────┐ ┌────────┐ ┌────────┐              │
│  │ Neo4j Graph│ │ Schema │ │ Events │              │
│  └────────────┘ └────────┘ └────────┘              │
├─────────────────────────────────────────────────────┤
│        Telemetry Ingestion (4-5)                     │
│  ┌───────┐ ┌────────────┐ ┌─────────┐              │
│  │ Kafka │ │ Collectors │ │ Parsers │              │
│  └───────┘ └────────────┘ └─────────┘              │
└─────────────────────────────────────────────────────┘
```

## Use Cases

1. **Agent Platform Intelligence** - Cost attribution, loop detection, abuse spotting
2. **Service Dependency Graph** - Blast radius analysis, failure propagation
3. **Risk-Aware AI-Native CI/CD** - Deployment gates with graph-aware risk scoring
4. **IaC Governance Graph** - Terraform impact analysis via structural reasoning

## Quick Start

```bash
pip install -r requirements.txt
cp config/settings.example.yaml config/settings.yaml
python -m src.runtime.engine
```
