---
name: config-gc
description: Garbage collection for your Claude Code configuration — scan ~/.claude for redundant, stale, or orphaned items and clean up with per-item confirmation. Use when the user says "clean up my config", "config GC", "too many skills", "audit my setup", or "my .claude is bloated".
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Config GC — Garbage Collection for Claude Code Setups

Borrowed from runtime garbage collection: periodically scan for objects that are no longer referenced, redundant, expired, or low-value, and reclaim the space. The critical difference: **here, collection requires a human in the loop. Never delete autonomously.**

## When to Activate

- The user asks to clean up, audit, or slim down their Claude Code configuration
- The user complains about too many skills, noisy hooks, or slow session startup
- A monthly/periodic config review is due
- After installing a large skill pack (e.g. this repo), to reconcile overlaps with existing setup

Do NOT activate for: cleaning project source code (that's refactoring), clearing chat history, or uninstalling Claude Code itself.

## Design Philosophy

1. **Append-only configs leak.** Skills, memory files, hooks, and permission entries only ever get added. Without periodic review they rot silently.
2. **Regular audits beat one-time purges.** Scan every ~30 days, propose a small batch of candidates each time.
3. **Per-channel strategies.** Each accumulation type (skills, hooks, permissions, ...) has its own staleness signals — don't apply one rule everywhere.
4. **Soft-delete first.** Turn off (skills: `skillOverrides` `"off"`) or rename to `.disabled` (orphaned hook scripts) > move to `~/.claude/_gc_trash/` > real deletion. Always keep an undo path.
5. **Forced human-in-the-loop.** Every candidate gets its own `[y/n/skip]` confirmation. No "yes to all" shortcut.
6. **Keep a log.** Every GC run appends to `~/.claude/gc_log.md`: what was touched, why, and how to undo it.

## Scan Channels

| # | Channel | Path | Staleness / redundancy signals |
|---|---------|------|--------------------------------|
| 1 | Skills | `~/.claude/skills/*/` | Heavily overlapping names; never triggered in recent transcripts; domain mismatch with the user's actual work; broken or empty SKILL.md |
| 2 | Memory | `~/.claude/**/memory/*.md` + its index | Multiple index entries for one topic; contents contradicting newer entries; dates that have passed; orphan files missing from the index; sub-100-word fragments that should merge |
| 3 | Hooks | `~/.claude/hooks/` (and `$CLAUDE_CONFIG_DIR/hooks/`) + settings | Scripts present on disk that no hook config (user/local/project settings, plugin `hooks.json`) and no other hook script references; old versions superseded by rewrites |
| 4 | Permissions | `permissions.allow` in `settings.json` / `settings.local.json` | Duplicate entries; specific entries already covered by a wildcard (e.g. `Bash(git push)` when `Bash(*)` or bare `Bash` is allowed); one-off grants from past experiments |
| 5 | MCP servers | `~/.claude.json` or project `.mcp.json` | Servers that fail to connect; functional duplicates; long-unused |
| 6 | Scheduled reminders / jobs | wherever the user keeps them | Fired one-shots older than 30 days; jobs whose target scripts no longer exist |
| 7 | Project history | `~/.claude/projects/*/` | Stale handoff snapshots; session records superseded by newer state |
| 8 | Runtime caches | `cache/`, `file-history/`, `logs/`, `shell-snapshots/` | Sort by size and mtime; propose items >30 days old and large |

## Workflow

1. **Scan** all channels (or the subset the user names). Collect candidates with: path, channel, signal that flagged it, size, last-modified.
2. **Rank** by confidence (broken/orphaned = high; merely old = low) and present as a numbered table. Cap each run at ~20 candidates — GC is periodic, not exhaustive.
3. **Confirm one by one.** For each candidate show the evidence, then ask `[y/n/skip]`. The user can stop at any point.
4. **Soft-delete confirmed items**: for skills, set `"skillOverrides": {"<name>": "off"}` in settings (the `/skills` menu writes this to `.claude/settings.local.json`) or move the folder to `_gc_trash/<date>/` — a renamed `foo.disabled/SKILL.md` still loads; prefer `.disabled` rename only for hook scripts the scan below found no reference to and the user confirmed (renaming a script a hook config still references makes that hook fail, not turn off); use the `_gc_trash/<date>/` move for other files. Permission entries live in JSON (no comments possible): back up the settings file, record each removed entry verbatim in `gc_log.md`, then remove it from the `allow` array (see the example below: a timestamped backup per entry, write to a temporary file and swap it in only on success). Only hard-delete when the user explicitly asks.
5. **Log** the run to `~/.claude/gc_log.md`: timestamp, items actioned, undo instructions.
6. **Report**: reclaimed size, channels still healthy, suggested next review date.

## Example Scan Commands

Hook scripts with no reference found (channel 3). A hook can be wired from several places, and a script can be a helper that another hook script sources or imports, so search all of them. Run from the project root so the project's own settings are included:

```bash
(
  CFG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
  refs=()
  for r in "$CFG/settings.json" "$CFG/settings.local.json" \
           "$HOME/.claude/settings.json" "$HOME/.claude/settings.local.json" \
           ./.claude/settings.json ./.claude/settings.local.json; do
    [ -f "$r" ] && refs+=("$r")
  done
  while IFS= read -r r; do refs+=("$r"); done < <(find "$CFG/plugins" -path '*/hooks/hooks.json' 2>/dev/null)
  for f in "$CFG"/hooks/* "$HOME"/.claude/hooks/*; do
    [ -f "$f" ] || continue
    name=$(basename "$f")
    others=()
    for g in "$(dirname "$f")"/*; do [ -f "$g" ] && [ "$g" != "$f" ] && others+=("$g"); done
    grep -qF -- "$name" "${refs[@]}" "${others[@]}" /dev/null 2>/dev/null \
      || echo "NO-REFERENCE-FOUND (candidate only): $f"
  done | sort -u
)
```

A `NO-REFERENCE-FOUND` line is a candidate, not proof: other projects' `.claude/settings*.json` are not searched, and a script can be called by a path built at run time. Show the user where you looked and ask before touching it. Never rename a file that another hook script sources or imports; that breaks the hook instead of turning it off, and a broken guard hook that fails without exit 2 stops guarding silently.

Redundant permission entries (channel 4) — duplicates, and specific grants shadowed by a wildcard. User-scope grants live in `~/.claude/settings.json`; "don't ask again" approvals pile up per project in `<project>/.claude/settings.local.json`. Run the check once per file:

```bash
F=~/.claude/settings.json   # or <project>/.claude/settings.local.json, one per project the user names
jq -r '.permissions.allow[]' "$F" | sort | uniq -d
if jq -e '.permissions.allow | index("Bash") or index("Bash(*)")' "$F" >/dev/null; then
  jq -r '.permissions.allow[]' "$F" \
    | grep '^Bash(' | grep -vF 'Bash(*)'
fi
```

Largest stale caches (channel 8) — `du -k` instead of GNU-only `find -printf`, so it works on macOS/BSD too:

```bash
find ~/.claude/file-history ~/.claude/shell-snapshots -type f -mtime +30 \
  -exec du -k {} + 2>/dev/null | sort -rn | head -20
```

Soft-delete with undo path (capture the date once so the log can't disagree with the directory):

```bash
gc_date=$(date +%Y-%m-%d)
mkdir -p ~/.claude/_gc_trash/$gc_date
mv ~/.claude/skills/dead-skill ~/.claude/_gc_trash/$gc_date/
echo "$(date +%Y-%m-%dT%H:%M:%S) moved skills/dead-skill -> _gc_trash/$gc_date/ (undo: mv back)" >> ~/.claude/gc_log.md
```

Removing a confirmed-redundant permission entry (JSON has no comments — back up, edit into a temporary file, swap it in only on success, then log). Each removal gets its own timestamped backup, so an earlier undo path is never overwritten. Without `jq` it falls back to Python (`python3`; on Windows `python` or `py -3`), and if neither works it changes nothing:

```bash
(
  F="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"   # or <project>/.claude/settings.local.json
  ENTRY='Bash(git push)'
  LOG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/gc_log.md"
  BAK="$F.bak-gc-$(date +%Y%m%d-%H%M%S)-$$"
  cp -p "$F" "$BAK" || { echo "backup failed; nothing changed"; exit 1; }
  if command -v jq >/dev/null 2>&1; then
    jq --arg e "$ENTRY" '.permissions.allow -= [$e]' "$F" > "$F.tmp-gc"
  else
    PY=""
    for c in python3 python "py -3"; do $c -c 'import json' >/dev/null 2>&1 && { PY=$c; break; }; done
    [ -n "$PY" ] || { echo "neither jq nor Python found; nothing changed"; rm -f "$BAK"; exit 1; }
    $PY -c 'import json, sys
sys.stdout.reconfigure(encoding="utf-8")
d = json.load(open(sys.argv[1], encoding="utf-8-sig"))
d["permissions"]["allow"] = [x for x in d["permissions"]["allow"] if x != sys.argv[2]]
print(json.dumps(d, ensure_ascii=False, indent=2))' "$F" "$ENTRY" > "$F.tmp-gc"
  fi && [ -s "$F.tmp-gc" ] && mv "$F.tmp-gc" "$F" \
    && echo "$(date +%Y-%m-%dT%H:%M:%S) removed permission entry: $ENTRY from $F (undo: restore from $BAK or re-add)" >> "$LOG" \
    || { rm -f "$F.tmp-gc"; echo "edit failed; $F unchanged (backup: $BAK)"; exit 1; }
)
```

## Anti-Patterns

- **Bulk approval.** Asking "delete all 15? [y/n]" defeats the design. One item, one decision.
- **Hard-deleting on first pass.** If there's no `_gc_trash/` copy or `.disabled` rename, you did it wrong.
- **Treating "old" as "dead".** A skill untouched for 60 days may be seasonal (tax season, quarterly reviews). Age is a signal, not a verdict — that's why a human confirms.
- **Cleaning memory by truncation.** Merging two contradicting memory files requires reading both and keeping the newer truth, not deleting the longer one.
- **Touching anything outside `~/.claude`** (or the project's `.claude/`). Config GC never wanders into source trees.

## Best Practices

- Run after big additions, not just on a calendar: installing a 50-skill pack is exactly when overlap with existing skills appears.
- When two skills overlap, prefer disabling the one with the weaker trigger description — it's the one that was probably never firing anyway.
- Permission cleanup is the highest-value channel per minute spent: redundant allow-entries make security review harder.
- Keep `gc_log.md` forever. It's tiny, and "when did I disable that hook and why" comes up more often than you'd think.

## Related Skills

- `skill-stocktake` — audits skill *quality*; config-gc audits skill *existence*. Run stocktake on what survives GC.
- `skill-scout` — the additive counterpart: finds what to install. config-gc is the subtractive half of the same lifecycle.
- `security:security-review` (if the security plugin is installed) — pairs well with the permissions channel.
