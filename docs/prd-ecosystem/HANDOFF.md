# Handoff contract (v1)

A handoff is what one unit (a workflow, an agent, a skill or the session) returns to its caller. It is the only thing,
together with file paths, that crosses a layer boundary (see [LAYERING.md](LAYERING.md), `## Isolation`).

- Schema: [schemas/handoff.schema.json](schemas/handoff.schema.json) (JSON Schema draft 2020-12).
- Examples: [handoff-implement.json](examples/handoff-implement.json), [handoff-test.json](examples/handoff-test.json),
  [handoff-review.json](examples/handoff-review.json).
- Phase 1 status: contract document only. No hook or workflow reads or writes handoffs at runtime yet.

## Fields

| field | type | meaning |
|---|---|---|
| `schemaVersion` | const `1` | contract version |
| `unitId` | string | id of this unit (for a tool call, its `tool_use_id`) |
| `parentId` | string or null | `unitId` of the caller; null when the caller is the session |
| `layer` | integer 0..4 | 0 hook, 1 session, 2 subagent, 3 workflow or skill, 4 MCP/CLI/FS |
| `kind` | `workflow`, `agent`, `skill`, `session` | unit kind |
| `name` | string | qualified unit name, for example `sdlc:implement` |
| `status` | `done`, `failed`, `blocked`, `partial` | outcome |
| `artifacts` | array of `{path, kind}` | files produced for the caller (paths only, never contents) |
| `changedFiles` | array of string | repository paths the unit changed, deduplicated |
| `signals` | object | `testsPass`, `buildOk`, `lintOk`, `unresolvedHigh`, `checkRefs`, `checkSkills`; each boolean, integer or null (null = not observed) |
| `summary` | string, at most 2000 characters | short plain-text summary |

All fields are required. `additionalProperties` is false at the top level and inside `artifacts` items and `signals`,
so a handoff cannot carry undeclared fields such as raw parent context. This is the schema side of the isolation rule.

## Mapping from sdlc leaf returns

How the return value of each sdlc leaf workflow maps onto a handoff. Field names were checked against the leaf sources
in `plugins/sdlc/workflows/` on 2026-11-30. The three examples above are built from this table.

| handoff | `sdlc:implement` (`implement.js:166-176`) | `sdlc:test` (`test.js:206-225`) | `sdlc:review` (`review.js:276-286`) | `sdlc:deliver` (`deliver.js:142-151`) |
|---|---|---|---|---|
| layer / kind / name | 3 / workflow / `sdlc:implement` | 3 / workflow / `sdlc:test` | 3 / workflow / `sdlc:review` | 3 / workflow / `sdlc:deliver` |
| status | `failed.length===0 && buildOk` -> done, else failed; `stopReason==='no-tasks'` (`:50,57`) -> blocked | `stopReason==='env'` -> blocked, `passed` -> done, else failed | `blocked===true` (`:30`) -> blocked, `unresolvedHigh===0` -> done, else failed | `status` completed -> done, partial -> partial, blocked -> blocked |
| artifacts | `[{path, kind: "record"}]` when `path` is not null, else `[]` | same | same | `reportPath` -> `[{path, kind: "report"}]` |
| changedFiles | union of `tasks[].changedFiles` (deduplicated) | `testFiles` | `[]` | `[]` |
| signals.buildOk | `buildOk` | null | null | `implementation.buildOk` |
| signals.testsPass | null | `passed` | `testsPass` (may be null) | `test.passed` |
| signals.unresolvedHigh | null | null | `unresolvedHigh` | `review.unresolvedHigh` |
| signals.lintOk/checkRefs/checkSkills | null | null | null | null |
| summary | `"implement done {done}/{total}, failed {failed.length}"` | `"test passed={passed} total={total} failed={failedCount}"` | `"review confirmed={confirmed} fixed={fixed} unresolvedHigh={unresolvedHigh}"` | `"deliver status={status}"` |

`unitId` is the `tool_use_id` of the Workflow call and `parentId` is the caller's `unitId` (null from the session).
Every leaf return field not listed here (for example `recordError`, `buildErrors`, `remaining`, `unresolved`) stays in
the leaf's record file and is reached through `artifacts`, not copied into the handoff.
