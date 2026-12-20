---
name: ralphinho-rfc-pipeline
description: Split an RFC into a multi-agent execution DAG — work units with dependencies, acceptance tests and a complexity tier that sets their stages (research to review), merged through a queue. Use when a feature is too large for a single agent pass or when managing merge queues across agent units.
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Ralphinho RFC Pipeline

Inspired by [humanplane](https://github.com/humanplane) style RFC decomposition patterns and multi-unit orchestration workflows.

Use this skill when a feature is too large for a single agent pass and must be split into independently verifiable work units.

This page is the operating checklist. The single source for the unit spec, the complexity tiers and the per-tier stages is
the `autonomous-loops` skill, file `references/ralphinho-dag.md`; when the two seem to
differ, that file wins.

## Pipeline Stages

1. RFC intake
2. DAG decomposition
3. Unit assignment
4. Unit implementation
5. Unit validation
6. Merge queue and integration
7. Final system verification

## Unit Spec

Use the `WorkUnit` fields of the reference: `id`, `name`, `rfcSections`, `description`, `deps` (other unit ids),
`acceptance` (concrete acceptance tests), `tier`, and the optional `rollbackPlan`.

## Complexity Tiers and Per-Unit Stages

Four tiers, `trivial`, `small`, `medium`, `large`; the tier sets the stages a unit goes through:

| Tier | Typical change | Stages |
|---|---|---|
| trivial | isolated edit, deterministic test | implement → test |
| small | a few files, low integration risk | implement → test → code-review |
| medium | multi-file behavior change | research → plan → implement → test → PRD-review + code-review → review-fix |
| large | schema, auth, performance or security | medium's stages → final-review |

Every unit ends with a merge-ready report.

## Merge Queue Rules

- Never merge a unit with unresolved dependency failures.
- Always rebase unit branches on latest integration branch.
- Re-run integration tests after each queued merge.

## Recovery

If a unit stalls:
- evict from active queue
- snapshot findings
- regenerate narrowed unit scope
- retry with updated constraints

## Outputs

- RFC execution log
- unit scorecards
- dependency graph snapshot
- integration risk summary
