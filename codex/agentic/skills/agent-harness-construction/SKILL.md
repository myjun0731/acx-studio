---
name: agent-harness-construction
description: Design and optimize AI agent action spaces, tool definitions, and observation formatting, including CodeAct and observation masking. Use when defining or revising an agent's tool set, action space, or observation format, or when a long-running agent's context fills with old tool output.
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Agent Harness Construction

Use this skill when you are improving how an agent plans, calls tools, recovers from errors, and converges on completion.

## Core Model

Agent output quality is constrained by:
1. Action space quality
2. Observation quality
3. Recovery quality
4. Context budget quality

## Action Space Design

1. Use stable, explicit tool names.
2. Keep inputs schema-first and narrow.
3. Return deterministic output shapes.
4. Avoid catch-all tools unless isolation is impossible.

## Granularity Rules

- Use micro-tools for high-risk operations (deploy, migration, permissions).
- Use medium tools for common edit/read/search loops.
- Use macro-tools only when round-trip overhead is the dominant cost.

## Observation Design

Every tool response should include:
- `status`: success|warning|error
- `summary`: one-line result
- `next_actions`: actionable follow-ups
- `artifacts`: file paths / IDs

## Error Recovery Contract

For every error path, include:
- root cause hint
- safe retry instruction
- explicit stop condition

## Context Budgeting

1. Keep system prompt minimal and invariant.
2. Move large guidance into skills loaded on demand.
3. Prefer references to files over inlining long documents.
4. Compact at phase boundaries, not arbitrary token thresholds.

### Progressive Disclosure

Expose only a short index up front: tool names and one-line skill descriptions. Load a skill's
full instructions, its reference files and any tools only it needs at the moment the task calls
for them. A description is the routing signal, so it must say when to use the skill; the body
is paid for only when used. Signs the index is too heavy: overlapping descriptions, tools the
agent never calls, or guidance that applies to one task type sitting in the always-on prompt.

The same rule applies to documents the agent reads at run time:
- Let the agent fetch documents through tools instead of pre-loading them into the prompt.
- Read tools take a line range or a byte cap and return line numbers, so the agent can ask for
  the next range instead of the whole file.
- Resolve every requested path and reject it unless it stays inside the allowed root (no `..`,
  no symlink escape); return a plain "not found" rather than the resolved path.
- Put a per-call and a per-task budget on loaded text. When a filter matches more than the
  budget, return the list of matches and let the agent choose, instead of truncating silently.
- Keep progress in a notes or state file the agent re-reads after compaction, rather than
  relying on the transcript to remember it.
- Add vector search only when lexical search and file structure stop being enough; return chunks
  with their source path and line range so the agent can open the original.

### Observation Lifecycle (Observation Masking)

Old tool output is the main source of context growth in long coding and debugging runs: logs,
file dumps and page bodies stay in the window long after the step that needed them.

Masking keeps the agent's reasoning and actions from every turn but replaces the raw tool
output of turns older than a recent window with a short placeholder, for example
`[output of turn 12 omitted: 480 lines of test log, saved to .agent/obs/12.log]`.

| | Masking | LLM summarization |
|---|---|---|
| Extra model call | none | one per compaction |
| Detail kept | recent outputs verbatim, older ones re-readable from disk | a lossy digest of everything |
| Prompt cache | each masking pass invalidates the cache from the first changed turn on; a window that slides one turn at a time does that every turn | the history is rewritten, but only at each compaction |
| Risk | the agent loses a fact it never restated | the summary drops or distorts a fact |

Rules:
- Mask observations, never the agent's own reasoning, decisions or the task statement.
- Keep a window of the last N observations verbatim (start with 5 to 10 tool results and tune
  against completion rate, not token count alone).
- Mask in batches, not one turn at a time: let the window grow to N + K, then replace the oldest
  K outputs at once. Every pass that changes an older turn breaks the cached prefix from that
  turn on, so masking one observation per turn pays a cache write on every turn. Batching is
  why the Claude API's context editing clears a minimum amount at a time.
- Write large outputs to a file and put the path in the placeholder, so the agent can re-read
  instead of re-running the command.
- Make the agent restate a fact it will need later (an error code, a failing test name) in its
  own words before the output that held it ages out.
- Combine with summarization only at phase boundaries; masking handles the steady state.

In Claude Code you do not control the transcript directly. The same effect comes from sending
long output to a file and reading only the matching lines, letting subagents read bulky
material and return conclusions, and keeping checkpoint notes that survive compaction. On the
Claude API, context editing that clears old tool results is the built-in form of masking.

## Architecture Pattern Guidance

- ReAct: best for exploratory tasks with uncertain path.
- Function-calling: best for structured deterministic flows.
- Hybrid (recommended): ReAct planning + typed tool execution.
- Code as action (CodeAct): best when one step combines many calls with loops, conditions or
  data transforms. See below.

## Code As Action (CodeAct)

Instead of one JSON tool call per turn, the agent writes a short program that calls the tools
as functions, and the harness runs it and returns what it printed. One program can loop over
50 files, filter results and branch on them, work that would otherwise take 50 turns.

Use it when:
- a step is a composition of tool calls (map, filter, join, retry) rather than one call;
- the data is too large to pass through the model between calls;
- the task is data analysis, file manipulation or batch lookups.

Avoid it when:
- each action is high-risk and must be approved one by one (deploy, migration, payment);
- there is no isolated runtime to execute untrusted generated code.

Contract:
1. Sandbox is mandatory: no host credentials, a scratch filesystem, network off or
   allow-listed, CPU, memory and wall-clock limits. See `security:agent-security-hardening`
   (if the security plugin is installed).
2. Expose tools as a small typed library with docstrings; the program is the only way to call them.
3. The observation is stdout plus a structured tail: exit status, exception type and message,
   and the paths of any files written. Truncate long stdout and point to the full file.
4. On an exception, return the traceback's last frame and let the agent fix the program;
   cap repair attempts like any other retry.
5. Keep the JSON tool path for actions that need per-call approval; mixing both is normal.

In Claude Code the closest form is the Bash tool (PowerShell on Windows) running a throwaway
script over many files. That tool is not a sandbox by default: it runs on the host with your
credentials, files and network, so it does not meet contract item 1. Running generated code
there one approved command at a time is ordinary tool use; before automating it as CodeAct,
put the execution in real isolation first (the `/sandbox` mode, a container or a VM).

## Benchmarking

Track:
- completion rate
- retries per task
- pass@1 and pass@3
- cost per successful task

## Verify The Work Product

Define a narrow completion check before the worker starts. Keep queue selection,
session hosting, action selection, and result validation separate so different
tools and models can share the same contract.

Make completion evidence-based: register a deterministic artifact check per work
item (a script, test or schema validator with a pass/fail exit code) and record
every attempt, failed and successful. Repair the artifact after a failed check,
then verify it again. A manual `done` status is not evidence that a validator passed.

```bash
# Example shape: the worker may only mark an item done after the check exits 0
if ./checks/adapter-docs.sh docs/architecture/harness-adapter-compliance.md; then
  echo "adapter-docs: verified" >> work-items.log
else
  echo "adapter-docs: failed check, repair and re-run" >> work-items.log
fi
```

Compact models can eventually choose or repair tool calls through these same
interfaces; the current flow does not train models or automate those repairs.

## Anti-Patterns

- Too many tools with overlapping semantics.
- Opaque tool output with no recovery hints.
- Error-only output without next steps.
- Context overloading with irrelevant references.
