---
name: autonomous-loops
description: Patterns and architectures for autonomous Claude Code loops, from simple sequential pipelines to RFC-driven multi-agent DAG systems, with the one decision tree for picking a pattern. Use when choosing, wiring or comparing autonomous loop patterns.
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Autonomous Loops Skill

> This is the canonical loop skill: the pattern write-ups and the only pattern decision tree live here.
> `continuous-agent-loop` covers running a chosen loop in production (gates, evals, recovery) and
> `loop-design-check` covers goals and runaway prevention; both link back here for pattern choice.

Patterns, architectures, and reference implementations for running Claude Code autonomously in loops. Covers everything from simple `claude -p` pipelines to full RFC-driven multi-agent DAG orchestration.

## When to Use

- Setting up autonomous development workflows that run without human intervention
- Choosing the right loop architecture for your problem (simple vs complex)
- Building CI/CD-style continuous development pipelines
- Running parallel agents with merge coordination
- Implementing context persistence across loop iterations
- Adding quality gates and cleanup passes to autonomous workflows

## Loop Pattern Spectrum

From simplest to most sophisticated:

| Pattern | Complexity | Best For |
|---------|-----------|----------|
| [Sequential Pipeline](#1-sequential-pipeline-claude--p) | Low | Daily dev steps, scripted workflows |
| [Infinite Agentic Loop](#2-infinite-agentic-loop) | Medium | Parallel content generation, spec-driven work |
| [Continuous Claude PR Loop](#3-continuous-claude-pr-loop) | Medium | Multi-day iterative projects with CI gates |
| [De-Sloppify Pattern](#4-the-de-sloppify-pattern) | Add-on | Quality cleanup after any Implementer step |
| [Ralphinho / RFC-Driven DAG](#5-ralphinho--rfc-driven-dag-orchestration) | High | Large features, multi-unit parallel work with merge queue |

---

## 1. Sequential Pipeline (`claude -p`)

**The simplest loop.** Break daily development into a sequence of non-interactive `claude -p` calls. Each call is a focused step with a clear prompt.

Pipeline script, permission flags, and variations: [references/sequential-pipeline.md](references/sequential-pipeline.md). Read it when writing the pipeline.

### Key Design Principles

1. **Each step is isolated** — A fresh context window per `claude -p` call means no context bleed between steps.
2. **Order matters** — Steps execute sequentially. Each builds on the filesystem state left by the previous.
3. **Negative instructions are dangerous** — Don't say "don't test type systems." Instead, add a separate cleanup step (see [De-Sloppify Pattern](#4-the-de-sloppify-pattern)).
4. **Exit codes propagate** — `set -e` stops the pipeline on failure.

---

## 2. Infinite Agentic Loop

**A two-prompt system** that orchestrates parallel sub-agents for specification-driven generation. Developed by disler (credit: @disler).

Two-prompt architecture and the orchestration pattern: [references/infinite-agentic-loop.md](references/infinite-agentic-loop.md).

### Implementation via Claude Code Commands

Create `.claude/commands/infinite.md` from [references/infinite-command.md](references/infinite-command.md). The command parses `spec_file`, `output_dir` and `count` from the arguments placeholder, then runs five phases: read the spec, find the highest existing iteration, plan a different creative direction per agent, deploy sub-agents in parallel, and (infinite mode) loop in waves of 3-5 until context is low. The file lives in `references/` because the skill loader would replace the placeholder if it appeared in this body.

**Invoke:**
```bash
/infinite specs/component-spec.md src/ 5
/infinite specs/component-spec.md src/ infinite
```

### Batching Strategy

| Count | Strategy |
|-------|----------|
| 1-5 | All agents simultaneously |
| 6-20 | Batches of 5 |
| infinite | Waves of 3-5, progressive sophistication |

### Key Insight: Uniqueness via Assignment

Don't rely on agents to self-differentiate. The orchestrator **assigns** each agent a specific creative direction and iteration number. This prevents duplicate concepts across parallel agents.

---

## 3. Continuous Claude PR Loop

**A production-grade shell script** that runs Claude Code in a continuous loop, creating PRs, waiting for CI, and merging automatically. Created by AnandChowdhary (credit: @AnandChowdhary).

Core loop, installation, usage, `SHARED_TASK_NOTES.md`, CI failure recovery, completion signal, and configuration: [references/continuous-claude.md](references/continuous-claude.md). Read it before running or configuring the loop.

---

## 4. The De-Sloppify Pattern

**An add-on pattern for any loop.** Add a dedicated cleanup/refactor step after each Implementer step.

Why negative instructions fail and the separate cleanup pass (alone and inside a loop): [references/de-sloppify.md](references/de-sloppify.md).

### Key Insight

> Rather than adding negative instructions which have downstream quality effects, add a separate de-sloppify pass. Two focused agents outperform one constrained agent.

---

## 5. Ralphinho / RFC-Driven DAG Orchestration

**The most sophisticated pattern.** An RFC-driven, multi-agent pipeline that decomposes a spec into a dependency DAG, runs each unit through a tiered quality pipeline, and lands them via an agent-driven merge queue. Created by enitrat (credit: @enitrat).

Architecture, RFC decomposition, complexity tiers, author-bias elimination, merge queue with eviction, data flow, worktree isolation, and design principles: [references/ralphinho-dag.md](references/ralphinho-dag.md). Read it before building a DAG pipeline.

### When to Use Ralphinho vs Simpler Patterns

| Signal | Use Ralphinho | Use Simpler Pattern |
|--------|--------------|-------------------|
| Multiple interdependent work units | Yes | No |
| Need parallel implementation | Yes | No |
| Merge conflicts likely | Yes | No (sequential is fine) |
| Single-file change | No | Yes (sequential pipeline) |
| Multi-day project | Yes | Maybe (continuous-claude) |
| Spec/RFC already written | Yes | Maybe |
| Quick iteration on one thing | No | Yes (sequential pipeline) |

---

## Choosing the Right Pattern

### Decision Matrix

```
Is the task a single focused change?
├─ Yes → Sequential Pipeline
└─ No → Is there a written spec/RFC?
         ├─ Yes → Do you need parallel implementation?
         │        ├─ Yes → Ralphinho (DAG orchestration)
         │        └─ No → Continuous Claude (iterative PR loop)
         └─ No → Do you need many variations of the same thing?
                  ├─ Yes → Infinite Agentic Loop (spec-driven generation)
                  └─ No → Sequential Pipeline with de-sloppify
```

### Combining Patterns

These patterns compose well:

1. **Sequential Pipeline + De-Sloppify** — The most common combination. Every implement step gets a cleanup pass.

2. **Continuous Claude + De-Sloppify** — Add `--review-prompt` with a de-sloppify directive to each iteration.

3. **Any loop + Verification** — Use (if the qa plugin is installed) `qa:verification-before-completion` as a gate before commits.

4. **Ralphinho's tiered approach in simpler loops** — Even in a sequential pipeline, you can route simple tasks to Haiku and complex tasks to Opus:
   ```bash
   # Simple formatting fix
   claude -p --model haiku "Fix the import ordering in src/utils.ts"

   # Complex architectural change
   claude -p --model opus "Refactor the auth module to use the strategy pattern"
   ```

---

## Anti-Patterns

### Common Mistakes

1. **Infinite loops without exit conditions** — Always have a max-runs, max-cost, max-duration, or completion signal.

2. **No context bridge between iterations** — Each `claude -p` call starts fresh. Use `SHARED_TASK_NOTES.md` or filesystem state to bridge context.

3. **Retrying the same failure** — If an iteration fails, don't just retry. Capture the error context and feed it to the next attempt.

4. **Negative instructions instead of cleanup passes** — Don't say "don't do X." Add a separate pass that removes X.

5. **All agents in one context window** — For complex workflows, separate concerns into different agent processes. The reviewer should never be the author.

6. **Ignoring file overlap in parallel work** — If two parallel agents might edit the same file, you need a merge strategy (sequential landing, rebase, or conflict resolution).

---

## References

| Project | Author | Link |
|---------|--------|------|
| Ralphinho | enitrat | credit: @enitrat |
| Infinite Agentic Loop | disler | credit: @disler |
| Continuous Claude | AnandChowdhary | credit: @AnandChowdhary |

## Reference Files

- [references/sequential-pipeline.md](references/sequential-pipeline.md) — pattern 1 script, permission flags, variations. Read when writing a `claude -p` pipeline.
- [references/infinite-agentic-loop.md](references/infinite-agentic-loop.md) — pattern 2 two-prompt architecture. Read when setting up spec-driven parallel generation.
- [references/infinite-command.md](references/infinite-command.md) — the `/infinite` command file. Copy it to `.claude/commands/`.
- [references/continuous-claude.md](references/continuous-claude.md) — pattern 3 loop, flags, CI recovery. Read before running the PR loop.
- [references/de-sloppify.md](references/de-sloppify.md) — pattern 4 cleanup pass. Read when adding a cleanup step.
- [references/ralphinho-dag.md](references/ralphinho-dag.md) — pattern 5 DAG orchestration. Read before building an RFC-driven pipeline.
