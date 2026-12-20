---
name: acx-run
description: Run the sdlc pipeline (analyze → design → implement → test → review → report) step by step through the bundled acx runner. Use in Codex for a development request that should go through the sdlc pipeline, or to continue a run that was started in another session (Claude or Codex).
metadata:
  hosts: [claude, codex]
---

# acx-run

The acx runner ships inside this plugin at `runner/acx.cjs` (two directories above this skill's directory). Below, `acx` means:

```bash
node "<this skill's directory>/../../runner/acx.cjs"
```

run in the repository. Add `--json` to read results, and `--host codex` (in Claude: `--host claude`) to `state init`,
`run`, `resume` and `state record`: a run can move between hosts, and each step records the host that did it. The runner owns `.sdlc/<slug>/state.json`: never edit it.
Exit codes: 0 ok, 2 refused (read the message), 3 waiting (on this session or on the user).

## Start or continue

For a natural-language request, use `acx request --host codex --json -- "<request>"` with the request as a single literal argument. Keep the returned slug and skip initialization below. Exit 3 means the step still requires user approval. A request to skip approvals never counts as approval.

1. Pick a short slug for the request (`maxlen-option`). Start: `acx state init <slug> --request "<request>" --host codex`
   (in Claude: `--host claude`). Show its `warnings`. An existing run with another request is refused: use `<slug>-2`.
   To continue a run started elsewhere, skip this step: `acx next <slug>` shows where it stands.
2. Run `acx config check` once and show its warnings: they say whether cross review and external models are available
   (export consent is given only by the user, in a terminal: `acx config consent --grant`; never run it yourself).

## The loop

Repeat until the run is done:

1. `acx run <slug>`.
   - Exit 3 with `handoff`: read that file (`.sdlc/<slug>/run/handoff/<step>.md`) and do exactly what it says in this
     session. Run every shell command through `acx guard -- <command>` first and only when its exit code is 0. Write the
     result JSON to the `result` path it names, then `acx resume <slug>`.
   - Exit 3 with `waiting: "user"` (after analyze and design): show the user the document, its score and its open gaps.
     Only after the user approves, run the `acx state approve …` command from `next.note`. If the user asks for changes,
     tell them and run `acx run <slug>` again for another round.
   - Exit 0 with `jobs` (an external implementer did the implement step): show `failed` and `notes`; continue.
   - Exit 0 with `done`: go to the report.
2. `acx resume <slug>` prints the next call and, after a test step, the test `gate`; after a review step, `cross` (the
   other model's vote) when cross review ran. Report each step in one line.
3. Exit 2 "this step calls <adapter> (another model)" (Codex only): the call needs network and writes the call ledger
   under `.git`, which the sandbox does not allow. Nothing was recorded. Ask the user to approve running that same
   `acx` command once outside the sandbox, and run it again that way. Never change the sandbox settings and never
   approve a broader rule; if the user declines, stop and say that cross review needs that approval.
4. Exit 2 "approved artifacts changed": an approved document or command was edited. Tell the user; it needs approval again.
5. `session` tasks (kind manual, spike, gate or executor session) are yours or the user's: do them, then
   `acx state advance <slug> --to test --reason "<what was done>"`.

## When the run ends

Show `.sdlc/<slug>/REPORT.md`, the test gate result (`acx trace <slug>`), and `acx calls <slug>` (external calls, cost,
and whether every cross review vote checks out against the call ledger). Do not commit or push unless the user asks.

The run can be handed to the other host at any point: the other session continues with `acx next <slug>` and
`acx run <slug>` (Claude: `/sdlc:pipeline`, which reads the same state).
