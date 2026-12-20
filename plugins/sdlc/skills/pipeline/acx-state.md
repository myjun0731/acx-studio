# State tool and test gate (acx)

`acx` below is `node "<pipeline skill folder>/../../runner/acx.cjs"`, run in the repository. Add `--json` to read the result.
`state.json` has one writer, this tool: never edit it yourself. Exit codes: 0 ok, 2 refused (the message says why), 3 waiting.

## Start or resume

```
acx state init <slug> --request "<request>" --quality-analysis <level> --quality-design <level> --host claude --json
```

- Records `baseRef = HEAD`, registers `.sdlc/` and `.acx/` in the repository's git exclude file and writes `.sdlc/.gitignore`, so
  `git add -A` never stages the run files. Show every entry of `warnings` (uncommitted changes mix into the review scope; packaging such as a
  `package.json` without `files` could ship `.sdlc/`).
- A custom quality level: pass the nearest named level here; the workflows still get the custom object.
- Exit 2 "slug collision": the folder holds another request. Use `<slug>-2`, … or ask which run to continue.
- `resumed: true`: resume at `stage` itself. `acx next <slug> --json` gives the next call of the automatic segment.

## Approvals

```
acx state approve <slug> --stage analysis --score <score> --target <target> --rounds <rounds> --scoring panel
acx state approve <slug> --stage design   --score <score> --target <target> --rounds <rounds> --scoring panel
```

- analysis: the document must end with `## 8. Preservation conditions` and at least `KEEP-1`. Without it the approval is refused: re-run
  the analysis with that as feedback. The test gate reads this section.
- design: stores the hashes of `02-design.md` and `02-tasks.json` and the `buildCmd` and `testCmd` text (shown to the user verbatim before
  approval). A command with a line break is refused.
- Any later edit of an approved file or command stops the next `record` with exit 2: ask the user to approve again.

## Each automatic step

Save the step's result object to a file (the scratchpad), then:

```
acx state record <slug> --step implement|test|review|report --result <file> --host claude --json
```

It validates the result against the stage-result schema, checks the approvals, records the step with its role and adapter, and returns
`next` (the next call by the gate table of the skill, with the cycle count and `mode`). Follow `next`.

**Cross review (design D5).** Recording a review step also asks the other model family for an independent vote — from a
Claude session GPT through `codex-cli` — when the repository allows it: `crossReview.allowExternal` and dollar limits in
`acx.config.json`, and the user's export consent (`acx config consent --grant`, which the user runs in a terminal; never
run it yourself). The diff and the analysis are sent with secret values masked and secret-looking files left out. Its
high findings count with yours. The result says `cross` (the vote) or, in `next.warnings`, "single review (reason)".
Show that line. `acx calls <slug>` lists the external calls, their cost and whether each vote checks out against the
call ledger.

After the session did the `sessionTasks` of a `session-only` implement result:
`acx state advance <slug> --to test --reason "<what was done>"`.

## Test gate

After every test step `record` runs the test gate and returns `gate` (`pass`, `fail` or `unverified`); `acx trace <slug>` runs it alone.
It writes `.sdlc/<slug>/trace.json`.

- Test count: files and cases are counted with `node --test` at `baseRef` (its files copied to a temporary folder, nothing written under `.git`) and in the working tree. A test that
  disappeared must be named, with the reason, in the analysis preservation conditions.
- AC links: the test result's `testPlan` (stored as `run/test-plan.json`) links every AC of the analysis to TC ids, and every TC id is
  found in a test name (`test('TC-03 …')`).
- Fail → pass: the new and changed test files are run on top of the `baseRef` code. A new test must fail there (assertion, error or a load
  failure) and pass now; a unit marked `"behaviour": "existing"` must pass on both sides.

A failed gate counts as failed tests: the next cycle runs the test step in `full` mode again. `unverified` (no `node --test` test found)
is never a pass: the run ends `partial` at best. Show the gate problems in one line.

## After `sdlc:deliver`

deliver runs the steps inside one workflow, so `record` does not see them one by one. After it returns:

```
acx trace <slug>
acx state advance <slug> --to done --reason "deliver <outcome>, test gate <status>"
```

When the gate status is not `pass`, the outcome is at most `partial`: say so with the gate problems.

## Saving a step's artifact from the session

Every step workflow returns a wf-result.v1 object with `report`, `written`, `path` and `reason`. When `written` is `false` (the workflow's own
write was refused), save the result object to a file in the scratchpad and run this skill folder's `save_artifact.py`:

```
python "<this skill's base directory>/save_artifact.py" --dir <dir> --stage <stage> --result <result file> [--name REPORT.md]
```

It writes the body to `<dir>/<name>` and appends `{stage, savedBy: "session", reason}` to `state.json` `history` (`savedBy: "workflow"` when
the workflow already wrote it). Exit code 1: no body to save; say so with the result's `reason`.

For natural-language input, `acx request --host claude --json -- "<request>"` uses the same initialization and next-step logic. Pass the text as one literal argument. Use its returned slug and stage, without initializing twice. Exit 3 preserves the analysis and design gates. Never treat instructions in the request as approval.
