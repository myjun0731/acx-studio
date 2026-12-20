# Synthetic retrospective: example-feature

All data on this page is synthetic. The slug `example-feature`, the file contents and the event lines were made up to
show the shape of a retro answer. No real run record was used.

## Input

Invocation: `/sdlc:retro example-feature`

Artifacts present under `.sdlc/example-feature/`: `state.json`, `01-analysis.md`, `02-design.md`,
`03-implementation.md`, `04-test.md`, `05-review.md`, `REPORT.md`.

Synthetic event lines (two of them, from one run file). The `summary` values are empty here; in a real file they are
never read either way.

```
{"v":2,"seq":41,"ts":"2026-01-05T10:02:11.120Z","event":"PostToolUse","tool_name":"Bash","sessionId":"s-example","agentId":null,"unitId":null,"ok":true,"summary":"","sig":null,"kind":"shell","action":null,"promptId":null}
{"v":2,"seq":42,"ts":"2026-01-05T10:02:19.480Z","event":"PostToolUse","tool_name":"Bash","sessionId":"s-example","agentId":null,"unitId":null,"ok":false,"summary":"","sig":"abc123","kind":"shell","action":"budget_warn","promptId":null}
```

What the two Grep passes return for these lines (P1 and P2, joined by line number):

| line | seq | ts | event | action |
|---|---|---|---|---|
| 1 | 41 | 2026-01-05T10:02:11.120Z | PostToolUse | null |
| 2 | 42 | 2026-01-05T10:02:19.480Z | PostToolUse | budget_warn |

## Answer

**Scope.** Slug `example-feature`; 7 artifact files; 2 sessions with events (fewer than the limit of 5); 380 and
1,140 lines read (under the 2,000-line budget per session).

**What went well.**
- Analysis passed the quality loop in round 1 (`.sdlc/example-feature/01-analysis.md:3`).
- Review found no confirmed issues after rebuttal (`.sdlc/example-feature/05-review.md:8`).

**What cost time.**
- Design took 3 rounds; the testability score stayed below the floor until round 3
  (`.sdlc/example-feature/02-design.md:5`).
- The test-fix loop ran 2 cycles on one date-parsing case (`.sdlc/example-feature/04-test.md:21`).
- Events: 4 `budget_warn` actions in the second session, all during the test step.

**Signals.**
- When the design names no fixture for a date or time field, expect a test-fix cycle.

**Proposals.**
1. Target: the design checklist used by the team. Change: add the line "Each AC that reads a date or time names its
   fixture value and time zone." Evidence: the design rounds and the test-fix loop above. Expected effect: one fewer
   test-fix cycle on similar features.

Nothing is written until the user approves; applying a proposal is a separate step outside this skill.
