# Layering conventions (Phase 1)

How the layers of an act session may call each other, how they exchange data, how far they fan out in parallel, which
model each kind of work uses, and how deep subagent nesting may go. This is the public copy of the Phase 1 layering
rules (decision D2 and D9 in [DECISIONS.md](DECISIONS.md)).

| layer | name | what it is |
|---|---|---|
| 0dep | hook | plugin hook scripts (`hooks/hooks.json`); they observe and may block, they never start work |
| 1dep | session | the main Claude Code conversation |
| 2dep | subagent | an agent started with the Agent tool (plugin `agents/*.md` or a built-in agent) |
| 3dep | workflow, skill | a Workflow script (`workflows/*.js`) or a skill |
| 4dep | MCP/CLI/FS | MCP servers, command line tools and the file system |

## Redefinition of PRD REQ-02 and REQ-12

- PRD REQ-02 ("call anything, keep upper and lower layers apart") means three paths:
  (1) workflow to workflow is leaf only, one level (the runtime throws on a second level; `check_refs.py` reports
  an orchestrator called through `workflow()` as an ERROR);
  (2) subagent to subagent through the Agent tool is allowed for N levels, N at most
  `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` (runtime default 3, recommended value 3);
  (3) the session layer orchestrates sequentially (the sdlc `pipeline` skill).
  Nesting workflows inside workflows is excluded because the runtime throws.
- PRD REQ-12 ("recursion depth and cycle prevention") is met for depth by the two runtime limits (one workflow level,
  the subagent depth variable). Cycle detection (A calls B calls A) is a Phase 2 item (REQ-015).

## Call permission table

Rows are the caller, columns the callee. "no" means the call is not available or not allowed.

| caller \ callee | 2dep subagent | 3dep workflow | 3dep skill | 4dep MCP/CLI/FS |
|---|---|---|---|---|
| 0dep hook | no (observe/block only) | no (observe/block only) | no (observe/block only) | FS under .act/ only |
| 1dep session | yes | yes (orchestrators included) | yes | yes |
| 2dep subagent | yes, if tools include Agent, within CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH | no (the Workflow tool is treated as session only) | yes | within the agent's tools |
| 3dep workflow | yes, via agent() | leaf only, one level (calling an orchestrator is a check_refs ERROR) | through an agent | through an agent |

- Workflow to workflow: "leaf only, one level". A workflow may call `workflow()` only on a leaf workflow (one that
  does not call `workflow()` itself).
- Subagent to subagent: "within CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH". The calling agent needs the Agent tool, either
  declared in `tools` or inherited because `tools` is omitted (see the last section).
- The `check_refs.py` message for a nested workflow call says that the rule applies to workflow nesting only and points
  here.

## Isolation

Layers exchange handoff artifacts and file paths only.
Raw parent context is not passed down.

- The handoff contract is [HANDOFF.md](HANDOFF.md) with the schema
  [schemas/handoff.schema.json](schemas/handoff.schema.json).
- The schema enforces the rule: `additionalProperties` is false at the top level, in `artifacts` items and in
  `signals`, so a handoff cannot carry undeclared fields such as raw parent context.
- A caller passes a task description and paths. A callee returns a handoff, and the caller reads files from the listed
  paths when it needs details.

## Fault isolation

A failure stays with the unit that failed. The sdlc `implement` workflow (`plugins/sdlc/workflows/implement.js`)
propagates task failures by three rules:

1. A task whose `dependsOn` lists a task that ended `failed` is not started. It is recorded as `failed` with the note
   `Prerequisite task failed: <ids>`.
2. A task agent that returns no result is recorded as `failed` with the note `agent failed`.
3. Other tasks in the same wave keep running: one failed task does not cancel the rest of its wave, and later waves
   still run every task whose prerequisites did not fail.

runguard follows the same idea on its side. Each recorder feature runs in its own `try`, so an error in one feature is
logged and skipped without stopping the other features or the event record. The circuit breaker keeps a separate scope
per subagent (`circuitBreaker.agents[<agent id>]`): error signatures, retry counts and exit signals seen in one agent
are judged only at that agent's `SubagentStop`, so repeated errors in agent x never produce a block or would_block for
agent y.

## Parallelism

| layer | parallel means | limit | variable | source |
|---|---|---|---|---|
| 3dep workflow | `parallel()` or `Promise.all` over `agent()` calls | 16 concurrent agents | `CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS` | Claude Code documentation, workflows page |
| 2dep subagent | several Agent tool calls in one turn (from the session or from an agent that has the Agent tool) | 20 concurrent subagents | `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` | Claude Code documentation, sub-agents page |
| 1dep session | several Agent tool calls in one message | same limit as the subagent row | `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` | Claude Code documentation, sub-agents page |
| 0dep hook | none (hooks for one event run in parallel, but a hook does not fan out work) | - | - | Claude Code documentation, hooks page |

- Fan-out beyond the limit is queued by the runtime, not rejected.
- For planning a fan-out (batch size, ordering, cost), use the agentic `parallel-execution-optimizer` skill.

## Model policy

Work type to model (D9). Static `model:` in agent frontmatter plus per-call model choice already cover PRD REQ-04;
Phase 1 adds only this table. The value set below covers every `model:` value used by `plugins/*/agents/*.md`.

| model | work type | examples |
|---|---|---|
| `haiku` | exploration, classification, summarization | file search, triage, log summaries |
| `sonnet` | implementation, review, general analysis | code changes, reviewers, build fixers |
| `opus` | design, hard judgment, scoring | architecture, design review panels, judges |
| `fable` | special purpose: long-form writing, document conversion | migration write-ups, long reports |
| `inherit` | general helpers that follow the caller's model | utility agents used from many places |

## Depth

| setting | value | note |
|---|---|---|
| recommended depth (CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH) | 3 | keep the runtime default; if the pilot shows a cost problem, lowering it to 2 is a Phase 2 item |
| workflow nesting | 1 | fixed by the runtime (a second level throws) |

## Agents without a tools declaration

Six agents omit `tools` in their frontmatter, so they inherit the session tools. The 1a-0 spike (Q-05) observed that
the inherited set includes the Agent tool (`TOOLS_OMITTED_INCLUDES_AGENT = True` in
`plugins/runguard/hooks/rg_caps.py`). Phase 1 handling for each:

| agent | plugin | handling | reason |
|---|---|---|---|
| `database-architect` | dev-toolkit | keep as is | keep as is: inherits Agent, so nesting is possible within CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH; write-capable implementation/design agents with no delegation intent; add explicit tools in Phase 2 if delegation is observed |
| `database-optimizer` | dev-toolkit | keep as is | keep as is: inherits Agent, so nesting is possible within CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH; write-capable implementation/design agents with no delegation intent; add explicit tools in Phase 2 if delegation is observed |
| `java-pro` | dev-toolkit | keep as is | keep as is: inherits Agent, so nesting is possible within CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH; write-capable implementation/design agents with no delegation intent; add explicit tools in Phase 2 if delegation is observed |
| `legacy-modernizer` | dev-toolkit | keep as is | keep as is: inherits Agent, so nesting is possible within CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH; write-capable implementation/design agents with no delegation intent; add explicit tools in Phase 2 if delegation is observed |
| `sql-pro` | dev-toolkit | keep as is | keep as is: inherits Agent, so nesting is possible within CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH; write-capable implementation/design agents with no delegation intent; add explicit tools in Phase 2 if delegation is observed |
| `test-automator` | dev-toolkit | keep as is | keep as is: inherits Agent, so nesting is possible within CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH; write-capable implementation/design agents with no delegation intent; add explicit tools in Phase 2 if delegation is observed |

These agents stay write-capable because users call them for implementation work. An agent written only for auditing or
reviewing declares `tools` explicitly instead of inheriting them.

Agent choice for read-only stages: an audit, verification, classification or review stage of a workflow dispatches an
agent whose frontmatter declares `tools` without Write, Edit or Agent (for example `data-db:database-reviewer`,
`security:security-reviewer`, `arch:architect`, the `*-reviewer` agents of lang-toolkit, mobile and web-frontend). It does
not dispatch one of the six agents above, or any other write-capable implementation agent, for such a stage.
`sql-db-audit`, `migration-verify` and `db-diff` follow this. A stage that has no read-only agent (a generic agent, or the
generic fallback when the dedicated agent is not installed) also inherits the session tools, so its prompt states the
read-only rule. The review lanes of `review-changes` take their agent from the roster slot `review.lang.<type>/agent`
(`write: false`), so the same rule applies to the roster default of such a slot. The `sql_mapper`, `migration` and
`schema` lanes default to `data-db:database-reviewer` (ADR-047); `sql-pro` and `database-architect` stay available through
`args.roster` for a caller that wants them.

Removing Write, Edit and Agent does not make an agent read-only on its own: `data-db:database-reviewer` keeps Bash, and
its body suggests running `psql` and `EXPLAIN ANALYZE`. A workflow that dispatches such an agent for a read-only stage
still puts the read-only rule (no state-changing commands, no database connection) in the prompt. That reviewer is
written for PostgreSQL; for checks across other dialects the stage prompt names the dialect skills, and a
dialect-neutral read-only reviewer can replace it later without changing this rule.

## Pilot

The Phase 1 nesting pilot is `plugins/runguard/agents/delegation-pilot.md`: `tools: Read, Grep, Glob, Agent(Explore)`,
`model: sonnet`, no write tools. It delegates one read-only lookup to a subagent so that the recorder can show the
nested call. The deterministic check is in the `pilot` test group; the live-session observation is recorded in the
Phase 1 completion report.
