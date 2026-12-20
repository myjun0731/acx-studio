# Review Checklist and Anti-Patterns

Give the reviewer sub-agent (strongest model tier) the plan file and this checklist. Ask it to report each finding as
`CRITICAL` (plan cannot be executed as written) or `MINOR`, citing the step. Fix every CRITICAL finding, then re-review
the changed steps before setting `Status: reviewed`.

## Checklist

1. **Coverage** — every part of the objective maps to at least one step; nothing in the plan is outside the objective.
2. **Step size** — each step fits one PR (one reviewable concern, roughly a day of work or less).
3. **Cold start** — each context brief names the files, prior outputs and decisions it needs; no "as above" or
   "see step N" for required facts.
4. **Dependencies** — every step that reads an output of another step lists it in "Depends on"; the graph has no cycles.
5. **Parallelism** — steps marked parallel share no files, migrations or generated outputs.
6. **Verification** — every step has exact commands and observable exit criteria; the invariants are checkable commands.
7. **Rollback** — every step that changes data, schema or a public interface has a concrete rollback.
8. **Mode** — the git/gh mode matches the pre-flight result (direct mode has no branch or PR instructions).

## Anti-patterns

- **Kitchen-sink step** — one step touches unrelated areas ("refactor auth and add logging").
- **Hidden dependency** — two "parallel" steps edit the same file or both add a migration.
- **Vague exit** — exit criteria like "works correctly" or "code is clean" with no command.
- **Context by reference** — a brief that only says "continue from step 2".
- **Big-bang last step** — removal or cut-over of the old path happens with no intermediate step that runs both.
- **Test-later** — tests are deferred to a final step instead of shipping with each change.
- **Unowned invariant** — an invariant that no step's verification actually runs.
