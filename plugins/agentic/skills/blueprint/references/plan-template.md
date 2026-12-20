# Plan Template

Copy this into `plans/<project>-<objective-slug>.md`. Keep every step self-contained: an agent that reads only the
header and one step must be able to execute that step.

````markdown
# Plan: <objective>

- Project: <project>
- Created: <YYYY-MM-DD>
- Mode: <pr-workflow | direct>   <!-- pr-workflow needs git + gh; direct edits in place -->
- Default branch: <main>
- Status: <draft | reviewed | in-progress | done | abandoned>

## Invariants (verify after every step)

- <e.g. all existing tests pass: `npm test`>
- <e.g. no provider imports in core: `! grep -r "from providers" src/core`>

## Dependency graph

| Step | Depends on | Parallel with | Model tier | Status |
|------|------------|---------------|------------|--------|
| 1 | — | — | strongest | pending |
| 2 | 1 | 3 | default | pending |
| 3 | 1 | 2 | default | pending |

## Step 1: <title>

**Context brief** — what exists today, which files matter (paths), the decisions already made, and why this step
exists. No references to "the previous step"; restate what it produced.

**Tasks**
1. <concrete change with file paths>
2. <...>

**Branch / PR** — `plan/<slug>-step-1`, PR into `<main>` (direct mode: none).

**Verification**
```bash
<exact commands that must succeed>
```

**Exit criteria**
- <observable, checkable outcome>
- Invariants above still hold.

**Rollback** — <how to undo: revert the PR / restore file X / drop migration Y>.

## Mutation log

| Date | Change | Steps | Reason |
|------|--------|-------|--------|
````

## Light variant

For 3–4 step plans, drop the dependency graph table and keep, per step: context brief, tasks, verification, exit
criteria. Because the table is gone, add a `**Status** — pending | done | skipped | abandoned` line and a `**Depends on**` line
to each step. Keep the header, invariants and mutation log.
