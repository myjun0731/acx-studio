---
name: retro
description: User-invoked, read-only retrospective of one finished sdlc run (one `.sdlc/<slug>/` folder, plus optional runguard events) that reports what went well, what cost time, and rule-change proposals; it never edits files. Use after the completion report when the user asks for a retrospective.
disable-model-invocation: true
allowed-tools: Read, Grep, Glob
disallowed-tools: Edit, MultiEdit, NotebookEdit, Write
metadata:
  hosts: [claude, codex]
---

# retro

A retrospective for one sdlc run. It reads the run's artifacts and, when they exist, the runguard event lines of the
most recent sessions, then answers with findings and proposals. It changes nothing.

Nothing is written until the user approves; applying a proposal is a separate step outside this skill.

Works without runguard: event input is optional.

## When to use

- The user runs `/sdlc:retro <slug>` after the completion report (`REPORT.md`) of a pipeline run.
- The skill is never started by the model or by the pipeline (`disable-model-invocation: true`). The pipeline only
  mentions it as an optional step.

When NOT to use: a run that has not reached its report, or a request to change rules directly (that is the separate
step named in "Proposals" below).

## Ground rules

- Read-only. Use only Read, Grep and Glob. Do not create, edit or delete any file, including notes, logs and memory.
- One slug per invocation. If the user gives none or several, ask for exactly one and stop.
- Quote evidence by path and line (`.sdlc/<slug>/04-test.md:12`), never by pasting long excerpts.
- The `summary` field is never read.
- Do not copy secrets, tokens, host names or personal data from any artifact into the answer. Describe them
  ("a credential in a test fixture") instead.

## Input limits

| Input | Limit |
|---|---|
| Slugs | 1 (`.sdlc/<slug>/`) |
| Sessions with events | the 5 most recent sessions |
| Event lines | the last 2,000 lines per session |
| Event fields read | `seq`, `ts`, `event`, `action` |

- In the event lines the time key is `ts` (there is no `at` key) and there is no `rule` key: gate decisions are not
  recorded as events. The four fields above are the whole read set.
- The rotated file `events.1.jsonl` is read only while the session's line budget is not used up.
- `_spill/` folders are not read.

## Step 1: run artifacts

Read what exists under `.sdlc/<slug>/`: `state.json`, `01-analysis.md`, `02-design.md`, `03-implementation.md`,
`04-test.md`, `05-review.md`, `REPORT.md`. A missing file is a finding ("no review record"), not an error. Note for each
step: rounds or cycles used, score history if present, failures and how they were resolved, and items left open.

## Step 2: runguard events (optional)

`<act>` is the runguard act directory in the target repository (`.act/` by default; the name may be changed with
`RUNGUARD_DIR`). If `<act>/sessions/` does not exist, skip this step and say "no event input" in the answer.

1. Glob `<act>/sessions/*/runs/*/events.jsonl` and `<act>/sessions/*/runs/*/events.1.jsonl`. Group the files by
   session folder `<sk>`. Do not read `_spill/`.
2. For each file get its line count n with Grep, `output_mode: "count"`, pattern `^\{`.
3. Get the file's last `ts` with Grep, `output_mode: "content"`, `-o: true`, pattern P1, `offset: n-1`,
   `head_limit: 1`.
4. A session's recency is the largest last `ts` of its files. The values are fixed-width ISO 8601, so compare them as
   strings. Pick the 5 most recent sessions; on a tie order by `<sk>` ascending. Do not rely on Glob result order.
5. Give each session a budget of 2,000 lines. Walk its run files by last `ts`, newest first; inside a run read
   `events.jsonl` before `events.1.jsonl`. From a file take k = min(remaining budget, n) lines from the end:
   `offset: n-k`, `head_limit: k`. Stop when the budget reaches 0.
6. Grep each file twice with `-o: true` and `-n: true`: P1 for the head of the line (`seq`, `ts`, `event`), P2 for
   `action`. Join the two results by line number.

```
P1  ^\{"v":[0-9]{1,3},"seq":[0-9]{1,12},"ts":"[0-9T:.+Z-]{1,40}","event":"[A-Za-z]{1,32}"
P2  ,"action":(null|"[a-z_]{1,32}")
```

- P1 is anchored with `^`, so it matches at most once per line, and `offset`/`head_limit` work per line.
- P2 cannot match inside the `summary` value: a quote inside a JSON string is always escaped. It matches at most once
  per line.
- Neither pattern can reach the value after the `summary` key, so that value never enters the context.
- Lines that P1 does not match (v1 lines, cut lines) are skipped.
- Unknown `event` or `action` values are counted as they are, not interpreted.

From the joined fields count per session: events by `event`, actions such as `block`, `would_block`, `escalate`,
`cap`, `budget_warn`, `cycle` and `claim_conflict`, and gaps in `seq`.

## Step 3: answer

Answer in the conversation with these sections:

1. **Scope**: the slug, the artifact files read, the sessions read (count only, no session keys) and the line counts.
2. **What went well**: steps that passed on the first round, with evidence.
3. **What cost time**: retries, revision rounds, test-fix loops, review findings, blocked or escalated actions.
4. **Signals**: patterns worth recognising next time (one sentence each).
5. **Proposals**: each proposal names the target (a rule file, a skill, a config key), the exact text change, the
   evidence, and the expected effect. Proposals are text in the answer only.

## Proposals

Proposals stay in the answer. If the user approves one, applying it is done outside this skill, for example with
`growth-log` (to record the lesson) or `rules-distill` (to turn it into a rule). This skill does not call them.

See `examples/synthetic-retro.md` for a worked example on synthetic data.
