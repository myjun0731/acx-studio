---
name: context-budget
description: Routes live context checks to Claude Code's /context, /usage and /skill-doctor (or status line context_window fields) without scanning files, and runs a bounded static audit of CLAUDE.md, rules, skills, MCP and agents only on request. Use for context-budget or remaining-capacity questions.
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Context Budget

Use Claude Code's native meters for live session usage. Keep the separate,
estimated installation audit behind an explicit opt-in.

## Default: Live Context

Treat an invocation with no audit request as a live-context request. This
includes requests for the current window, remaining capacity, headroom, token
usage, or a context breakdown.

For this default path:

- Do not call or use tools.
- Do not scan or read files.
- Do not run shell commands, `claude` subcommands, debug logging, or MCP discovery.
- Reply with only the native command and one short explanation.

Route by the question:

| Question | Native command | Guidance |
| --- | --- | --- |
| What is in the window, how much is left | `/context` | Live breakdown of the context window by category. |
| Session cost, plan limits, activity | `/usage` | `/cost` and `/stats` are aliases. |
| Which skills cost context, which are used | `/skill-doctor` | Per-skill context cost and usage frequency. |
| A persistent meter | status line | The status line command receives `context_window.used_percentage` / `remaining_percentage` (may be null early in a session), `context_window.context_window_size` and `cost.total_cost_usd` on stdin. See the [status line docs](https://code.claude.com/docs/en/statusline). |

See the [Claude Code command reference](https://code.claude.com/docs/en/commands).

A skill cannot invoke a slash command on the user's behalf. Never replace
the native command with an estimated scan and never infer an audit request from
phrases such as "context is heavy" or "how much is left."

## Explicit Static Audit

Run an installation/configuration audit only when the user explicitly says
`--audit`, "audit installed components," or equivalent unambiguous wording.
`--verbose` changes report detail; it does not opt into an audit by itself.

If the audit scope is ambiguous, ask for the project root and whether to include
`~/.claude/` before reading anything. Keep every audit bounded and read-only:

1. Inspect only the named project root, `~/.claude/` when included, and the named
   plugin install roots.
2. Never recursively enumerate the home directory, `~/.claude/projects/`
   transcripts, plugin caches outside the named roots, debug logs, or unrelated worktrees.
3. Never launch `claude`, an MCP server, or a debug session to count tools.
4. Cap inventory output at 50 entries per component class. Summarize the rest.
5. Do not write temporary logs or copy configuration content into the report.

Audit only what Claude Code loads eagerly:

- **CLAUDE.md:** `~/.claude/CLAUDE.md`, `./CLAUDE.md` or `./.claude/CLAUDE.md`,
  `./CLAUDE.local.md`, and ancestors of the working directory, plus their `@path`
  imports (up to 4 hops). Subdirectory CLAUDE.md files load on demand: report separately.
  Flag files over 200 lines.
  When no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` exists at or above the
  working directory, every `AGENTS.md` and `.claude/AGENTS.md` there and in its ancestors
  loads instead (v2.1.277+): count them. With the **Project instructions** setting
  `claude-md-and-agents-md` they load alongside CLAUDE.md; check `/config` before counting.
- **Auto memory:** the project's `MEMORY.md` index loads at every session start when auto
  memory is on; the memory files it points to load only when read.
- **Rules:** `~/.claude/rules/` and `.claude/rules/` (recursive). Rules without
  `paths:` frontmatter load eagerly; rules with `paths:` load only for matching files.
- **Skills listing:** `description` + `when_to_use` of each skill (truncated at 1,536
  characters each). The whole listing is budgeted at 1% of the context window
  (`skillListingBudgetFraction` setting or `SLASH_COMMAND_TOOL_CHAR_BUDGET`).
- **Agents:** `description` of each subagent in `.claude/agents/`, `~/.claude/agents/`
  and plugin `agents/`.
- **MCP:** count configured servers in `.mcp.json` and `~/.claude.json` only. Tool
  schemas cannot be measured statically; say so and point to `/context`.

Full skill, agent and command bodies, and path-scoped rules, are on-demand content.
Report their disk size separately from estimated eager overhead instead of
adding every body to the session baseline.

## Audit Output

Return a compact report containing:

- exact paths inspected;
- estimated eager overhead by component class;
- installed counts and the heaviest entries;
- assumptions, unavailable measurements, and up to three optimizations.

Every calculated token number is an estimate of static configuration overhead,
not live session context. Do not claim that an estimate is reported by Claude Code,
current, exact, or evidence of realized savings. Direct the user back to `/context`
for current usage and `/skill-doctor` for measured skill cost.

## Optional Selected-Record Diagnostic

Inspect a persisted record only when the user explicitly selects that file for this diagnostic. This is separate from the default live-context request and the installation audit.

Claude Code stores sessions at `~/.claude/projects/<project>/<session-id>.jsonl`. The format is
internal and changes between versions; prefer `/export` when you need the conversation itself.
For this diagnostic, explicitly select a stable, regular JSONL file or a snapshot you
intend to inspect. Replace the example path below; this does not find or resume a session.
The snippet prints aggregate byte counts only. It reads one line at a time, so memory use depends
on the largest record; avoid very large records and actively growing files.

```sh
python3 - "/path/to/selected-session.jsonl" <<'EOF'
import json
import sys

total = attachment = other = unclassified = 0
try:
    with open(sys.argv[1], "rb") as source:
        for raw in source:
            size = len(raw)
            total += size
            try:
                record = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                unclassified += size
                continue
            record_type = record.get("type") if isinstance(record, dict) else None
            if not isinstance(record_type, str):
                unclassified += size
            elif record_type == "attachment":
                attachment += size
            else:
                other += size
except OSError:
    print("Cannot read selected JSONL file.", file=sys.stderr)
    raise SystemExit(1)

pct = attachment * 100.0 / total if total else 0.0
print(f"persisted {total}B | attachment records {attachment}B ({pct:.1f}%) | "
      f"other records {other}B | unclassified {unclassified}B")
EOF
```

The three categories add up to the original file bytes, including line endings and blank lines.
`attachment` is an exact record-type filter, not a guarantee about Claude Code's current internal
schema. Other records have a different string `type`; malformed JSON, invalid UTF-8, nonobject
values, missing or non-string types, and blank lines are unclassified. Neither category means
"conversation," and the percentage is only a share of persisted bytes.

These counts do not establish active context, remaining room, token usage, billing, or what a
resume loads. For current context and usage, use
[`/context` and `/usage` (`/cost` is an alias)](https://code.claude.com/docs/en/commands).
