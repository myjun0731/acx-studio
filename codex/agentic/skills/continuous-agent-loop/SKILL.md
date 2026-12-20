---
name: continuous-agent-loop
description: Patterns for continuous autonomous agent loops with quality gates, evals, and recovery controls. Use when running an agent loop that must self-check, gate on evals, and recover from failures.
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Continuous Agent Loop

This skill covers running a loop in production: quality gates, evals, failure modes and recovery.

## Loop Selection

Pick the pattern with the decision matrix in `autonomous-loops` ("Choosing the Right Pattern"). It is the
only selection tree; this skill does not keep a second one. Its patterns: 1. Sequential Pipeline, 2. Infinite
Agentic Loop, 3. Continuous Claude PR Loop, 5. Ralphinho / RFC-Driven DAG Orchestration (unit spec and tiers in
`autonomous-loops` references/ralphinho-dag.md; `ralphinho-rfc-pipeline` is the checklist on top of it).

## Combined Pattern

Recommended production stack:
1. the pattern chosen in `autonomous-loops` (for an RFC-sized feature, Ralphinho via `ralphinho-rfc-pipeline`)
2. quality gates ((if the review plugin is installed) `review:plankton-code-quality` + build/test/lint checks)
3. eval loop (`eval-harness`)
4. session persistence (checkpoint files in the repo that survive context compaction)
5. observation masking for runs of dozens of tool calls (`agent-harness-construction`, Observation Lifecycle)

## Failure Modes

- loop churn without measurable progress
- repeated retries with same root cause
- merge queue stalls
- cost drift from unbounded escalation

## Recovery

- freeze loop
- audit the loop's harness configuration (prompts, tools, gates)
- reduce scope to failing unit
- replay with explicit acceptance criteria
