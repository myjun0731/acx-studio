---
name: pipeline
description: >-
  SDLC pipeline protocol that chains analysis → design → implementation → test → review → report as sdlc dynamic workflow units, with judge-panel quality loops and approval gates. Use for "from analysis to report", "SDLC pipeline", "/sdlc:pipeline", or carrying feature development through to the end.
argument-hint: "<what to build or change> [quality: standard|high|strict|number]"
metadata:
  hosts: [claude]
---

# SDLC pipeline

Invoking this skill is itself the **opt-in to running dynamic workflows**. Call the `Workflow` tool with
`name: "sdlc:<step>"` in the order below. Artifacts accumulate in `.sdlc/<slug>/` of the target repository.

```
[user gates]                          [Claude auto-chaining]
 analyze ⟲ ─approve─▶ design ⟲ ─approve─▶ implement ─▶ test ⟲ ─▶ review ─┬─▶ report
   ▲ re-run on low quality or feedback      ▲                      ▲         │ if unresolved
   └── user decides                         └─ (back to the user only for design defects) └─ re-cycle test(verify)·review
```

| Step | Workflow | Invoked by | Artifacts |
|---|---|---|---|
| 1 Analysis | `sdlc:analyze` | **User gate** — quality loop + approval | `01-analysis.md` (+ per-round `01-analysis.rN.md`) |
| 2 Design | `sdlc:design` | **User gate** — quality loop + approval | `02-design.md`, `02-tasks.json` |
| 3 Implementation | `sdlc:implement` | Claude, automatic | Code changes, `03-implementation.md` |
| 4 Test | `sdlc:test` | Claude, automatic | Test files, `04-test.md` |
| 5 Review | `sdlc:review` | Claude, automatic | Fixes, `05-review.md` |
| 6 Completion | `sdlc:report` | Claude, automatic | `REPORT.md` |

`sdlc:deliver` is an orchestrator that bundles steps 3–6 into one workflow (see "Run in one go" below).

## 0. Preparation

1. **Request**: confirm from the arguments what to build or change. If missing, ask in one sentence.
2. **Quality level** (shared by analysis and design; may be set differently per step): if not in the arguments, ask once with `AskUserQuestion`.

   | Level | Target (weighted mean) | Per-criterion floor |
   |---|---|---|
   | `standard` | 75 | 60 |
   | `high` (default) | 85 | 70 |
   | `strict` | 92 | 80 |
   | Custom | `target` | `floor` |

   Also accepted: `mustHave` (items a majority of judges must rule met), `criteria` (`[{key, desc, weight}]`, replaces the defaults),
   `judges` (1–5, default 3), `maxRounds` (default 5), `patience` (rounds without improvement, default 2).
   Pass the quality to the workflows as an object: `{ level: "standard" }`, or `{ target: 80, floor: 65, mustHave: [...] }` for a custom level.
   A bare string such as `"standard"` is read as `{ level: "standard" }`. An unknown level falls back to `high`; the workflow logs it
   and its result carries `notes: ["unknown quality level '<x>', using high"]` — tell the user.
3. **Working directory**: `slug` = a kebab-case summary of the request. `dir = .sdlc/<slug>`.
4. **State**: `state.json` is written only by the bundled runner (`acx state`); never edit it. `acx` = `node "<this skill's base directory>/../../runner/acx.cjs"`.
   How to call it at each step, and the test gate: `acx-state.md` in this skill folder.
5. Start or resume: `acx state init <slug> --request "<request>" --quality-analysis <level> --quality-design <level> --host claude --json`.
   Show its `warnings`. Exit 2 "slug collision": use `<slug>-2`, … or ask which to continue. `resumed: true`: resume at `stage` itself
   (`analysis`/`design` with their user gate, `implement` … `report` via `acx next <slug>`, `done`: say it is finished).
6. **Router preflight** (only when the router is on — see "Is the router on?" below): run the core route skill's `route.py list` once,
   before the analysis step. The pipeline uses slots of every role plugin (research, arch, build, qa, review, docs). If any `role` line
   says `missing` or `partial`, show those lines with the install commands they print, add "a new session is needed after installing"
   (a plugin installed now is not loaded into this session), and ask the user with `AskUserQuestion` whether to continue. Continuing means
   the slots of those roles run degraded (a generic agent, listed in `degraded`). Never install anything yourself. When every role line
   says `installed`, say nothing and go on.

## 1. Analysis (user gate)

```
Workflow({ name: "sdlc:analyze", args: { request, dir, quality: { level: "high" } } })
```

`quality` is the analysis quality from step 0 in object form (`{ level }` or `{ target, floor, ... }`).

Inside the workflow, `write → judge-panel scoring → revise starting from the weakest criterion` repeats until
**score ≥ target + every criterion ≥ floor + must-have items met**. Stop conditions: `passed` (reached) · `stagnated` (no improvement for patience consecutive rounds) · `maxRounds` · `error`.

Show the result to the user: score/target, per-criterion scores, round history (`history`), remaining findings (summary of `gaps`), document path,
and every entry of `warnings` (for example investigation agents that returned nothing, so the document rests on fewer notes).
Then get a decision with `AskUserQuestion`.
Gate questions follow `hitl-gate.md` in this skill folder.

- **Passed (`passed`)**: approve / rewrite incorporating feedback / raise the bar and re-run
- **Below target (`stagnated`·`maxRounds`)**: run more rounds / answer the open questions and re-run with them as feedback / adjust the criteria / approve at the current level
- **Error (`error`)**: not a quality shortfall (`finalizeError`: the final document was not copied to its fixed path). Show the result's `error` as-is and re-run only after the cause is resolved. Do not offer an approve option.

When re-running, pass `args.previous = "<dir>/01-analysis.md"` and the user's answers and instructions as `args.feedback`
(with feedback, it starts from that document and writes the revised version first; without it, it scores the existing document first). **Repeat until the user approves.**
Once approved, run `acx state approve <slug> --stage analysis …` (`acx-state.md`; it needs the `## 8. Preservation conditions` section).

## 2. Design (user gate)

```
Workflow({ name: "sdlc:design", args: { dir, quality: { level: "high" } } })
```

Runs the same quality loop as analysis (criteria: traceability, structural soundness, implementability, testability, risk), and on finalization
extracts `02-tasks.json` (task ID, target files, prerequisite tasks, covered AC, build/test commands). Presenting results, deciding, and re-running work as in step 1.
If `taskCount` is 0, tell the user before approval, and show `warnings` as in step 1. Each task carries `kind` and `executor`: only `edit` tasks with
executor `workflow` are implemented by the workflow; name the others (spike, gate, manual, session) before approval, since the session does them. Show `buildCmd` and `testCmd` verbatim before approval. Once approved, run `acx state approve <slug> --stage design …`.

## 3–6. Automatic segment (do not ask the user)

After the design is approved, **do not ask for confirmation between steps**; call the next workflow right away. Read each result and decide
the next call with the gate rules below. When a step finishes, record it with `acx state record` (`acx-state.md`): it returns `next`
by the table below and, after a test step, the test `gate`. Report progress in one line only.

Start with implementation:

```
Workflow({ name: "sdlc:implement", args: { dir, checkpointCmd: <testCmd from 02-tasks.json> } })
```

`checkpointCmd` is the full regression command run once before the first edit (baseline) and at each wave boundary (dependency layer);
only failures the baseline did not have count, and a failed checkpoint stops the later waves (`stopReason: "checkpoint-failed"`, their tasks
in `failed`). Leave it out only for a very slow suite; then run the returned `checkpoints[]` `command` yourself after implement returns.

| Previous result | Next call |
|---|---|
| implement: `stopReason:"session-only"` (every selected task is a session task) | do the `sessionTasks` in the session; nothing to test or review from the workflow |
| implement: `stopReason:"no-tasks"` (no task selected — empty list, or only/skip left nothing); deliver ends `blocked` | check the task list and the only/skip ids; nothing ran |
| implement: `failed` empty and `buildOk` | test `{ dir, mode:"full", testCmd }` |
| implement: `failed` present (first time) | implement `{ dir, only: failed }` retry |
| implement: still `!buildOk` after the retry | end with report `{ outcome:{status:"blocked", blocker} }` |
| test: failed, `stopReason:"env"` | report (blocked) — state the environment problem in the report (and the writer errors if `writeFailed`) |
| test: `planFailed` (the plan failed, or `planEmpty`: it planned no test unit) or `writeFailed` (no new tests written) | run review, then re-cycle with test `{ mode:"full" }` (never `verify`) until a full run writes tests; after 2 cycles, report `partial` and name the cause (the writer errors from `writeErrors` for `writeFailed`, "test planning failed" for `planFailed`) |
| test: `passed` (and `planFailed`, `writeFailed` both false) | review `{ dir, baseRef, testCmd }` |
| test: failed (cycle < 2) | run review first, then re-cycle with test `{ mode:"verify" }` |
| review: `unresolvedHigh == 0` and tests pass | report |
| review: `unresolvedHigh > 0` or `testsPass == false` (cycle < 2) | test `{ mode:"verify" }` → review re-cycle |
| still unresolved after 2 cycles | report `{ outcome:{status:"partial", blocker} }` |

A cycle counts as clean only after a `full` test run has actually written new tests (`planFailed` and `writeFailed` both false): until then
every re-cycle uses `{ mode:"full" }`, never `verify`, so a verify-only run of the old suite cannot end the pipeline as completed.
If that full run returned `partialWrite:true` (some planned units were not written), do not re-cycle for it, but end with
report `{ outcome:{status:"partial", blocker} }` even when the cycle is otherwise clean, and name the units from `writeErrors` in the blocker.

**The only exception that returns to the user**: a failure caused by a **defect in the design itself** (conflicting requirements, an impossible
interface). Stop and ask, with evidence, whether to go back to the design step. Handle every other failure by the rules above.

When calling report, pass `args = { dir, baseRef, outcome, history: state.history }`. When it finishes, briefly convey the result summary from `REPORT.md`,
the unmet items in the requirement traceability matrix (and the `trace.json` gate result), and the remaining risks, and give the path.
Record the report step with `acx state record`.

Optional: run the retrospective skill (`/sdlc:retro`) after the report; it never runs by itself.

**When the report file was not written** (agents inside a workflow may be denied file writes): report returns `path: null`·`error`·`report`
(the body), deliver returns `reportPath: null`·`reportError`·`report`. Save the body to `<dir>/REPORT.md` yourself and say so.
`recordError` from `implement`·`test`·`review` means the same for records 03·04·05; it does not affect the gate decisions.

### Run in one go

Right after design approval you may run 3–6 as one (the gate rules above are implemented in the script):

```
Workflow({ name: "sdlc:deliver", args: { dir, baseRef, maxCycles: 2, history, checkpointCmd: <testCmd from 02-tasks.json> } })
```

`checkpointCmd` defaults to the `testCmd` of `02-tasks.json`. `checkpointCmd: false` turns the wave checkpoints off for a very slow suite;
then run the returned `checkpoints[]` `command` once yourself after deliver returns.

deliver's `outcome` is `completed`, `partial` or `blocked`; two more values end it before the test step and without a report:
`dry-run` (with `dryRun: true`: only implement's plan is returned) and `session` (every selected task is a session task: do `sessionTasks`
yourself). A failed regression checkpoint makes the outcome at best `partial` and names the wave in `blocker`; `notes` lists run facts
that are not a gate verdict (a retry that returned nothing, a failed augmentation).

After deliver returns, close the run as `acx-state.md` says (test gate, then `advance --to done`).

Step-by-step calls are the default (Claude can judge design defects between steps, and every step passes the state tool); `deliver` is for unattended runs.

### Role-plugin augmentation chaining (optional)

The sdlc leaves already use specialist **agents** from the role plugins (reviewers, architect, test-automator, etc.). You can go further and chain complete **workflows**, but the **one-level nesting limit** (if a child workflow launched by another workflow calls workflow() again, the runtime throws — nesting goes one level deep) decides which layer they go in.

Specialists are named here only by **slot id** (`<stage>.<name>/<kind>`, kind `agent`, `workflow` or `skill`). Which element fills a slot is decided at run time: the core route skill resolves each slot against the installed plugins, and the slot's default binding lives in the core plugin's `data/roster.json`. Do not write a fixed plugin-prefixed name in its place.

| Stage | Slots | Gate impact | Where it runs |
|---|---|---|---|
| analyze | `analyze.impact/workflow`, `analyze.codemap/workflow`, `analyze.explore/agent` | advisory | Session layer, before or after the analyze step. `analyze.impact/workflow` also runs in the deliver augment phase. |
| design | `design.approaches/agent`, `design.compare/workflow`, `design.writer/agent` | advisory | `design.approaches/agent` and `design.writer/agent` inside the design workflow; `design.compare/workflow` from the session layer. |
| implement | `implement.build-fix/agent` (stack children `implement.build-fix.<stack>/agent`), `implement.writer/agent` | blocks | Inside the implement workflow. |
| test | `test.writer/agent`, `test.coverage/workflow` | blocks | `test.writer/agent` inside the test workflow; `test.coverage/workflow` only in the deliver augment phase with `coverage: true`. |
| review | `review.generic/agent`, `review.lang/agent` (stack lanes `review.lang.<stack>/agent`), `review.security/agent`, `review.db/workflow`, `review.migration/workflow`, `review.changes/workflow`, `review.premerge/workflow` | blocks | Agent slots inside the review workflow. `review.db/workflow` and `review.migration/workflow` in the deliver augment phase or the session layer; `review.changes/workflow` and `review.premerge/workflow` (orchestrators) from the session layer only. |
| report | `report.writer/agent`, `report.docs/agent`, `report.retro/skill` | none | `report.writer/agent` inside the report workflow; `report.docs/agent` on request; `report.retro/skill` is only suggested to the user, never run by itself. |

"Gate impact" is the strongest value among the stage's slots:

- `blocks`: the slot's result feeds the stage's structured return and so the gate rules above. A slot with no installed candidate runs as a generic agent and is listed in `degraded`; a blocking security slot with no candidate carries `coverageGap: true` and its gate must never be reported as passed.
- `advisory`: the result is shown to the user or added to the report's "Augmented analysis" section. It never changes a cycle decision.
- `none`: no effect on any gate.

**Is the router on?** Run the core route skill's `route.py enabled` (it prints `on` or `off`; `ACT_ROUTE=on|off` in the environment wins, otherwise `defaultEnabled` in `roster.json`, which ships as `false`).
The route skill ships in the core plugin, which sdlc does not install. If that script is not there (core is not installed), treat the router as `off` and tell the user in one line that the router needs the core plugin.

- `off`: call every step workflow **without** `args.roster`. The workflows use their built-in defaults and report `rosterSource: "builtin"`. This is the same behavior as before slots existed.
- `on`: follow the core route skill **once per request**, not once per step. Build the registry (once per session), then run `route.py plan --text "<request>" --stage analyze --classified-by session --to report` with the stacks of the change (`--stack` takes a roster stack id such as `java`, `frontend_ts`, `frontend_react`, `dart`, `python_django`, or a taxonomy word). The pipeline always starts at analyze, so the stage is fixed instead of keyword-classified (a keyword guess can start at test or review and leave the design and implement slots unrouted); `--to report` plans every stage through report, so one `roster` covers all the steps. Keep that plan for the whole request and pass only its `roster` object as `args.roster` to the step workflows that consume it (the results then report `rosterSource: "args"`), plus the plan's `untrusted` list as `args.untrusted` when the plan has one. Do not pass the registry or the whole plan. If `route.py` ends with any other non-zero code, or the plan has no valid `roster`, continue without `args.roster`.
- Steps that consume `args.roster`: design, implement, test, review and deliver (which hands it down). Report always reports `rosterSource: "builtin"` (`report.docs/agent` and `report.retro/skill` are the session's). Analyze ignores it: the analyze-stage slots are advisory and called by the session (see "Layers" below).
- In both cases, tell the user in one line which slots came back in a result's `degraded` list, and name any `coverageGap` slot. A review result's `specialistGaps` (type classification or a specialist lane that ended without a result) is advisory and not in `unresolvedHigh`; mention it in the progress line and the report.

**Layers.**

- **Session/skill layer (here)** — no nesting limit. Call the workflow bound to a slot (`roster[<slot id>]` of the plan when the router is on, else the slot's default in `roster.json`) with `Workflow` before or after a step, and relay its result or pass it as context. **Orchestrators can be called too**:
  - Before analysis (large modules, onboarding): `analyze.codemap/workflow` with `args: { target: <path> }` → structure map as reference for the analysis document.
  - Change impact before design: `analyze.impact/workflow` → affected callers, data and contracts.
  - Comparing design options: `design.compare/workflow` → scored approaches as input to the design step.
  - Migration work: `review.migration/workflow` → verification of the migration.
  - Overall verdict before merge: `review.premerge/workflow` → GO/NO-GO (an orchestrator: session layer only, never inside `deliver`).
- **deliver layer (augment phase)** — with `augment: true`, after test↔review converges deliver calls the leaf workflows bound to `analyze.impact/workflow`, `review.db/workflow` (SQL/mapper changes) and `review.migration/workflow` (migrations) once, plus `test.coverage/workflow` with `coverage: true`, and adds them to the report's "Augmented analysis" section. **Not reflected in the gate** (cycle decisions use only the sdlc leaves' structured returns). Pass `roster` too when the router is on.
- Augmentation is expensive, so it is **off by default (opt-in)**. Keep its scope narrow.

**Saving a step's artifact from the session** (`written: false`): `save_artifact.py` in this skill folder, see `acx-state.md`.

## Rules

- No step does **git commit or push**. Commits and PRs only when the user asks after the report.
- Do not pass analysis or design documents to the next step without user approval. Conversely, do not ask for approval in the steps after implementation.
- Do not invent scores or pass/fail results that are not in the workflow results. Report failures and shortfalls as they are.
- Workflow size: a leaf step is a few to a few dozen agents; `deliver` adds them up. The `/config` workflow size does not cap saved `sdlc:*` workflows; the `Large workflow` warning does not block the run.
