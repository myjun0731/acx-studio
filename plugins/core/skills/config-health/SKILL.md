---
name: config-health
description: Runtime configuration integrity monitoring for Claude Code. Detects config drift, rule staleness, and hook wiring gaps at startup, with an optional per-tool mode. Complements a session-end (Stop hook) quality gate, if you have one, with startup soft monitoring.
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Config Health

A real-time monitoring layer. A session-end gate (Stop hook), if you have one, blocks at session end; config-health catches problems during the session — when cheap to fix.

## When to Activate

- After installing a session-end gate hook and wanting defense in depth
- When hooks silently stop firing
- When config rules accumulate but you're unsure which still work
- At session startup for config integrity scan
- Optionally before high-risk Edit/Write operations; this is opt-in, not default

## How It Works

Session Start → config-health scans rules/hooks (soft warnings, never blocks)
Session Work → optional PreToolUse guard, only if you wire it yourself
Session End → your Stop-hook gate, if any, verifies (hard block, exit 2)

Boundary: "Can this be fixed retroactively?" Config drift → config-health warns. Missing session deliverables → the Stop-hook gate blocks (hard exit 2).

## What It Monitors

1. Hook Wiring Audit: every script a hook command references, checked against
   disk. Runs at session start by default. An optional PreToolUse mode can also
   run it per matched Edit/Write call; that mode is not part of the default
   wiring and is not recommended unless you want the recurring cost.
2. Rule Health: every `rules/*.md` referenced from `CLAUDE.md` exists.
3. Guard Staleness: rules whose fire counter has been zero across the last five
   sessions recorded in `rule-health.jsonl` — the last five *records*, then
   filtered down to the ones complex enough to judge, so a verdict needs at
   least five records in total.

The default wiring is SessionStart only. PreToolUse is available as an opt-in
mode, but it is not recommended by default: it adds a fresh-process parse of
this script to every matched Edit and Write without adding tool-specific
evidence. See [PreToolUse Cost](#pretooluse-cost-opt-in).

## Hook Paths

Hook commands are split the way a shell splits them before any path is
checked, so a normal plugin install does not report every hook as missing:

- `~/.claude/scripts/x.py`, `$HOME/scripts/x.py` and `${USERPROFILE}/…` resolve
  against the user home.
- The plugin-root and project-dir placeholders (the `CLAUDE_PLUGIN_ROOT` and
  `CLAUDE_PROJECT_DIR` variables, braced or bare) are expanded.
- A bare relative path (`.claude/scripts/x.py`, `scripts/hooks/x.js`) is resolved
  under the project dir, the user home **and** the plugin root, because a hook
  command does not say which of those it runs from. It is reported only when it
  is missing from all three.
- A quoted word is one argument, so `python3 "C:\Program Files\ecc\guard.py"`
  is not cut at the space, and `;` `|` `&` inside quotes are part of the name
  rather than separators. One deliberate exception to shell quoting: a
  backslash escapes only whitespace, quotes and shell metacharacters — never
  another backslash, `$` or a backtick. So `C:\Tools\hooks\guard.py`,
  `\\server\share\x.py` and `C:\$Recycle.Bin\x.py` survive intact, which a
  POSIX escaper would mangle into paths that do not exist.
- An interpreter's program body is not a script path, and the two kinds are
  treated differently. `sh -c "python3 x.py"` is a command line, so it is
  scanned again as one; `-c`, `-lc` and `--command` all count, and an option
  in between (`bash -x -c`, `bash -o pipefail -c`) does not orphan the body.
  A `node -e` / `node -p` or `python -c` body is source in another language, where a
  string is a string: `p.join(r,'scripts/hooks/x.js')` is assembled at
  runtime and is not a file anything will open, so it is skipped. A missing
  file *named inside* a JS body is therefore not reported — the monitor cannot
  tell a path from a string.

What is **skipped rather than reported**: a token carrying a placeholder this
monitor does not resolve, a placeholder whose expansion lands outside the
audited roots, a single-quoted placeholder (the shell does not expand it), a
command with an unclosed quote anywhere in it including inside a `sh -c`
payload, and a `sh -c` chain nested deeper than three.

`--check` prints what was left unjudged, because a blind spot nobody can see
is not a health check:

| Line | Meaning |
|---|---|
| `N hook path(s) not audited` | placeholders or paths the monitor would not judge, plus commands it could not parse |
| `N hook command(s) have an unclosed quote` | commands with a quote that never closes — a typo, not a design decision |
| `N hook command(s) nested sh -c deeper than 3 levels` | nesting the monitor stopped following; the rest of the command was still audited |
| `N interpreter program body/bodies were skipped unjudged` | `node -e` / `node -p` / `python -c` bodies, where a file named inside is a string in another language and cannot be checked |
| `N settings file(s) could not be read` | **a warning, not info**: a malformed settings file is the one input whose contents decide the answer, and it was not audited |
| `N relative hook path(s) were satisfied by the user home or plugin root` | the multi-root trade: a project-scoped hook that is genuinely broken looks exactly like a healthy plugin one here |
| `$CLAUDE_PLUGIN_ROOT resolved to …` | the root it judged against |

On a plugin install whose hooks use bare relative paths, the last two lines are
the interesting ones. In the upstream ECC repository (where this monitor was
measured) a healthy install reports 0 findings with 23 program bodies skipped.
A relative path found under the project itself is not counted in the
cross-root line.

## Env Inputs

Findings are a function of the settings files and these variables, not of the
process environment:

| Variable | Effect |
|----------|--------|
| `CONFIG_HEALTH_USER_HOME` | user home; also what `~` and `$HOME` resolve to |
| `CLAUDE_CONFIG_DIR` | Claude data root; user settings and the rule-health log; default `~/.claude` |
| `CLAUDE_PROJECT_DIR` | project dir |
| `CONFIG_HEALTH_PLUGIN_ROOT` | pins the plugin root |
| `CLAUDE_PLUGIN_ROOT` | plugin root; `CONFIG_HEALTH_PLUGIN_ROOT` wins |

When a launcher sets `CLAUDE_CONFIG_DIR`, `~/.claude/settings.json` is not the
file Claude loads. The monitor reads `$CLAUDE_CONFIG_DIR/settings.json` instead,
and `--check` prints the root it resolved.

**More than one plugin installed?** The provider sets `CLAUDE_PLUGIN_ROOT` to
the root of the plugin that is *running*, so a settings line wired for a second
plugin is judged against the wrong directory. One variable cannot describe two
plugins; set `CONFIG_HEALTH_PLUGIN_ROOT` explicitly in that case.

**Standalone install?** Copy the entry point **and its three helper modules**
(`config_health_constants.py`, `config_health_paths.py`, `config_health_scan.py`)
into the same directory as `config-health.py`; the entry imports them by name.
That puts it where no plugin root is in its environment. Two things follow, and
both are worth acting on rather than ignoring:

- paths built on the `CLAUDE_PLUGIN_ROOT` placeholder become unresolvable, so they are skipped —
  silence, not verification;
- the plugin root is no longer one of the directories a relative path is checked
  against, so **ECC's own `scripts/hooks/x.js` references get judged against
  your project and your home, and the upstream ECC repository's 23 hooks (where
  this monitor was measured) produce 17 findings.**
  Those findings are not noise; they are the monitor correctly reporting that
  it cannot see the plugin.

Set `CONFIG_HEALTH_PLUGIN_ROOT` in the hook's `env` block, or wire those hooks
with `~` or `$HOME`, if you want them covered.

## PreToolUse Cost (opt-in)

`--pretool` is opt-in. If you wire it, it runs once per matched tool call —
typically every Edit and every Write — in a fresh process, and the audit runs on
every one of them. "Does this script exist" is a property of the settings files,
not of the call about to run, so a per-tool hook adds no tool-specific evidence.

Measured on the upstream ECC repository's **real 23 hook commands** (this
marketplace does not ship them), Python 3.12 on
Windows, interleaved A/B so scheduler drift cancels, median of 30 paired runs:

| | before | after |
|---|---|---|
| the wiring audit itself, in process | 4.33 ms | **3.83 ms** |
| parsing and compiling this script (a `__main__` script is never byte-cached) | 1.06 ms | 3.00 ms |
| whole `--pretool` process, median | 50.6 ms | 54.7 ms |
| `python -c pass`, for reference | 42.1 ms | 42.1 ms |

> These figures were measured on the earlier single-file monitor (42 KB). The
> shipped monitor is now a 25.4 KB `config-health.py` entry point plus three
> imported helper modules (about 24 KB together). Bytecode writing is disabled
> (the monitor is read-only), so all four files are parsed on every call;
> re-measure before quoting exact numbers.

Two things worth separating, because they point in opposite directions:

- **The audit got cheaper.** 4.33 ms → 3.83 ms, despite now doing strictly more
  work: expanding placeholders, splitting commands like a shell, and checking
  three roots per relative path. The old version spent that time producing 55
  findings about files that exist, each one a `stat` plus a formatted string.
- **The script got bigger, and that is the whole cost.** 10.7 KB → 42 KB is
  +1.9 ms of parse-and-compile on every invocation, because a script run as
  `__main__` is never byte-cached to a `.pyc`.

Net: **+4.1 ms on a ~55 ms hook invocation, about 8%**, and the honest
attribution is script size, not the audit. Stripping every docstring recovers
0.15 ms of the compile, so it is the code, not the prose.

This is why the default wiring keeps only `--startup`: the audit runs once per
session instead of once per matched tool call, and the parse cost goes with it.
Opt in only if the per-call check is worth about 8% on each matched call.

The hook payload is drained and discarded, never parsed and never printed. Its
size cannot change the verdict. `timeout` in the hook wiring, not the read, is
what bounds a hanging hook.

## Examples

Missing hook script:
`hook "PreToolUse" references missing script: .claude/scripts/ghost.py` → the
settings file points at a file that is not there. Still exit 0.

Dead rule reference:
`CLAUDE.md references missing rule file: rules/ghost.md` → exit 0.

Rule staleness:
`rule "dual-pool-forced-trigger" has not fired in the last 5 sessions → may be dead` — the
window is the five most recent records in `rule-health.jsonl`, judged only
when at least one of them is a complex session. Any positive count inside that window keeps the rule alive, even
in a short session: a count above zero means the rule did fire.

Healthy plugin install:
a hook that runs `scripts/hooks/guard.py` from the `CLAUDE_PLUGIN_ROOT`
placeholder, with the plugin installed → no finding. If `guard.py` is genuinely absent from the plugin →
one finding, still exit 0 — **provided `CLAUDE_PLUGIN_ROOT` (or
`CONFIG_HEALTH_PLUGIN_ROOT`) is set in the monitor's own environment.** Without
it the token is unresolvable and there is no finding either way.

What this monitor reads: the hook-wired settings files — `settings.json` in the
user dir, `.claude/settings.json` and `.claude/settings.local.json` in the project
dir; plus the plugin's own `hooks/hooks.json` when `CLAUDE_PLUGIN_ROOT` (or
`CONFIG_HEALTH_PLUGIN_ROOT`) is set — `CLAUDE.md` (in the project dir), and
`$CLAUDE_CONFIG_DIR/session-data/rule-health.jsonl` (default
`~/.claude/session-data/rule-health.jsonl`). It reads no documentation to find
references, and it does not count how many places a script is wired.

## Install

The monitor ships with this skill: `scripts/config-health.py` plus its three helper modules
(`config_health_constants.py`, `config_health_paths.py`, `config_health_scan.py`), which must stay in the
same directory. It is read-only and never blocks. It needs Python 3: `python3` (Windows: `python` or `py -3`).
On Windows the `python3` found first on `PATH` is often the Microsoft Store app-execution alias, a stub that
prints `Python` and exits 49 without running anything, so a `python3` command there fails silently. Run it once
by hand first:

```bash
python3 "${CLAUDE_PLUGIN_ROOT}/skills/config-health/scripts/config-health.py" --check
# Windows: python "${CLAUDE_PLUGIN_ROOT}/skills/config-health/scripts/config-health.py" --check
#          (or py -3 "...")
```

Wiring it as a hook is opt-in and is a settings change, so do it only when the user asks. The plugin cache
path changes when the plugin updates, so copy the four files to a stable place first — for example
`${CLAUDE_CONFIG_DIR:-~/.claude}/scripts/` — and point the hook there. If your launcher sets
`CLAUDE_CONFIG_DIR`, use that path in the hook command; `~/.claude` is not the file Claude loads in that setup.

**Important:** Merge these hook entries into your existing `hooks` object — do not replace it, or you will lose your existing hooks.

Default (SessionStart only). The command picks the first interpreter that really runs (`python3`, then
`python`, then `py -3`; the Windows Store stub fails `--version` and is skipped), and does nothing when none is
found, so the same entry works on macOS, Linux and Windows (Git Bash):

```json
{
  "hooks": {
    "SessionStart": [{"hooks": [{"type": "command", "command": "sh -c 'for p in python3 python \"py -3\"; do $p --version >/dev/null 2>&1 && exec $p ~/.claude/scripts/config-health.py --startup; done; exit 0'", "timeout": 60}]}]
  }
}
```

If you only use one platform, a plain `python3 ~/.claude/scripts/config-health.py --startup` (Windows:
`python ...` or `py -3 ...`) is enough.

Optional per-tool mode (opt-in; adds a fresh process on every matched Edit and
Write; not recommended by default). Claude Code never shows stderr from a
PreToolUse hook that exits 0, so `--pretool` prints its findings to stdout as one
JSON object, `{"systemMessage": "..."}`, which Claude Code shows to you as a
warning. It carries no permission decision, so the tool call still goes ahead.
With no findings it prints nothing:

```json
{
  "hooks": {
    "PreToolUse": [{"matcher": "Edit|Write", "hooks": [{"type": "command", "command": "sh -c 'for p in python3 python \"py -3\"; do $p --version >/dev/null 2>&1 && exec $p ~/.claude/scripts/config-health.py --pretool; done; exit 0'", "timeout": 60}]}]
  }
}
```

## Design Principles

1. Never block on process monitoring — config-health warns; a Stop-hook gate blocks
2. Check what a session-end gate can't — config behavior vs filesystem state
3. Bias every judgement toward silence, and count what you did not judge. A
   path this monitor cannot build is unknown, not missing. A relative path is
   reported only when it is missing under every audited root. The asymmetry is
   deliberate: silence costs a missed check, a false warning costs the user's
   trust in every other line this hook prints.
4. Say what you did not check. `--check` prints the skipped, unparsed and
   cross-root counts, so a blind spot can be found and fixed rather than
   assumed.

## Files

| File | Purpose | Hook |
|------|---------|------|
| scripts/config-health.py | CLI entry: startup, pre-tool, check | SessionStart; PreToolUse opt-in |
| scripts/config_health_constants.py | Constants, regexes, audit sets | — |
| scripts/config_health_paths.py | Path resolution and defensive reads | — |
| scripts/config_health_scan.py | Shell-command tokenising and scanning | — |
