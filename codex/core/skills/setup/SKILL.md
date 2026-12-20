---
name: setup
description: Initial setup for the core plugin — merge into ~/.claude the permission allowlist, status line, env, rules files, and other plugins' settings fragments, and turn on auto-update. Use for requests like "set up core", "apply the initial setup", or "/core:setup".
disable-model-invocation: true
metadata:
  hosts: [claude, codex]
---

# core:setup

Run `setup.py` in this skill folder to merge settings into `~/.claude/settings.json` and related files.

1. First run a preview. It changes nothing.
   ```
   python "<this skill's base directory>/setup.py"
   ```
2. Show the user the printed list of changes as-is, and ask whether to apply it.
   - If the output has a `statusLine:` note saying a different status line is already in use and was left alone (it ends with a `--force-statusline` hint), ask separately whether to replace it. If the user says yes, add `--force-statusline`.
3. If the user agrees, run it again with `--apply`.
4. Report the printed backup path and the result in a line or two. Also tell the user that the changes take effect from the next session.

Notes
- Never run `--apply` without the user's consent.
- Run it with `python3` (Windows: `python` or `py -3`).
- The preview can also list rules to remove from `permissions.allow`: the exact entries in `settings/base.json` `retiredAllow` (`Bash(git branch:*)` and `Bash(git remote:*)`), which an earlier setup added and no longer ships because they pre-approved destructive subcommands such as `git branch -D`. A rule is removed only when `managed/core/applied.json` (`allowAdded`) records that setup added it; an identical rule without that record may be the user's own, so it is kept and only reported as a note. Nothing else in the allowlist is removed. Each rule is removed only once: `--apply` records it in `managed/core/applied.json` (`retired`) and never removes it again, so a rule the user re-adds after applying stays on later runs. Point this out to the user before applying.
- `env` keys from `settings/base.json` are added only when missing. A key the user already set to another value (for example an opt-out `"0"`) is kept and shown as a note.
- Rules files: only the files setup wrote (recorded in `applied.json` `rules`) are replaced or removed under `<config folder>/rules/<plugin>/`. Other files the user keeps there stay. A file at a payload path that setup did not write is backed up to `<file>.bak-core-<timestamp>` before it is replaced.
- If everything is already applied, the script prints a `[core:setup vX.Y.Z]` line saying everything is already applied (plus any notes) and exits. It is safe to run repeatedly.
- If `settings.json` is not valid JSON or has an unexpected shape, the script names the problem and exits without changing anything. If writing fails during `--apply`, it prints the backup path; fix the cause and run `--apply` again.

## Migration check (act 3.0.0 renames)

When the user asks to check their settings after the act 3.0.0 plugin split (for example `Skill(dev-toolkit:…)` permission rules that stopped matching), run `migrate.py` in this skill folder. It reads `<config folder>/settings.json` and the current project's `.claude/settings.json` and `.claude/settings.local.json`, and compares them with `plugins/core/data/deprecated-plugins.json`.

1. Run the read-only check first. It writes nothing.
   ```
   python "<this skill's base directory>/migrate.py"
   ```
   Add `--project <path>` to check another project, or `--config-dir <path>` for another config folder.
2. Show the user the printed lines as-is:
   - `SUGGEST <scope> permissions.<list> <old> -> <new>`: a rule that names a moved skill or agent, with its new name (for example the `architecture-decision-records` skill rule moves from the `dev-toolkit` prefix to `Skill(arch:architecture-decision-records)`).
   - `REVIEW ...`: a rule that names a retired plugin but has no one-to-one replacement (such as a wildcard). The user edits it by hand.
   - `ORPHAN enabledPlugins ...` / `ORPHAN cache ...`: a retired shell plugin still enabled, or a cache folder of a marketplace that is no longer registered (for example `plugins/cache/claude-pro/`). These are only reported; the script never deletes them. The user can uninstall the plugin or remove the folder themselves.
3. If there are `SUGGEST` lines and the user agrees, run it again with `--apply`. Each settings file that changes is first copied to `<file>.bak-migrate-<timestamp>` (the printed `BACKUP` line), and only then rewritten. Only `SUGGEST` rules change.

Never run `--apply` without the user's consent. To undo, restore the `settings.json.bak-*` copy.
