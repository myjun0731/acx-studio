# Plan Mutation and Resumption

A plan changes only through these operations. Each one edits the plan file and appends one row to its
`## Mutation log` table (`| <date> | <operation> | <steps> | <reason> |`). Never delete a step's text silently.

## Operations

| Operation | When | Edit to the plan |
|-----------|------|------------------|
| **Split** | A step proves larger than one PR | Replace step N with N.1, N.2 …; each gets its own brief, verification and exit criteria; steps that depended on N now depend on the last part. |
| **Insert** | Missing prerequisite or follow-up discovered | Add step N.a (keep existing numbers stable); add its dependency edges; re-check that parallel steps still share no files. |
| **Skip** | Step no longer needed or already done elsewhere | Set its status to `skipped`; record why; make its dependents depend on its own dependencies. |
| **Reorder** | A dependency was wrong | Update "Depends on" and "Parallel with"; confirm the graph has no cycle; do not renumber. |
| **Abandon** | Objective dropped or replaced | Set plan `Status: abandoned`; mark unfinished steps `abandoned`; record what was merged and what to revert, if anything. |

After Split, Insert or Reorder, run the review checklist on the changed steps only.

## Resumption

To continue a plan in a new session:

1. Read the plan header, invariants, dependency graph (or, in the light variant, each step's Status and Depends on
   lines) and mutation log.
2. Run the invariant commands; if any fails, fix that before starting new work.
3. Pick the first step whose status is `pending` and whose dependencies are all `done` or `skipped`
   (several such steps may run in parallel).
4. In PR mode, check whether its branch or PR already exists (`git branch --list`, `gh pr list --head <branch>`) and
   continue it instead of starting over.
5. When its exit criteria pass, set the step to `done` (graph table, or the step's Status line in the light variant).
