---
name: skill-host-compat
description: Read-only Claude Code compatibility check for a skill - frontmatter fields, name, listing length, substitutions, location/precedence, invocation flags, context fork and plugin namespacing. Use before a skill PR or when a skill does not load, list or trigger as expected.
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Skill Host Compatibility (Claude Code)

Check one skill directory against the documented Claude Code skill contract before
opening a skill PR. This is a read-only checklist: read the files (for example with
`grep`/`awk`), report findings, and change nothing. Runtime behavior is out of scope
(see `skill-comply`). Reference: [Claude Code skills](https://code.claude.com/docs/en/skills).

## When to Activate

- Adding or editing a skill under `~/.claude/skills/`, `.claude/skills/` or a plugin's `skills/`
- A skill does not appear in `/`, never triggers, or loads the wrong copy
- A review asks whether a skill's frontmatter or substitutions are valid
- CI reports skill-compatibility findings

## Checks

Each check is PASS or FAIL unless marked WARN. Report FAILs separately from WARNs.

1. **Frontmatter block.** `---` on line 1 and a closing `---`. FAIL otherwise.
2. **Known fields only.** Top-level keys must be in the documented list:
   `name`, `description`, `when_to_use`, `argument-hint`, `arguments`,
   `disable-model-invocation`, `user-invocable`, `allowed-tools`, `disallowed-tools`,
   `model`, `effort`, `context`, `agent`, `background`, `hooks`, `paths`, `shell`,
   `metadata`, `license`, `compatibility`. Unknown keys (`version:`, top-level `origin:`,
   `tools:`) are silently ignored, so FAIL them: move provenance into `metadata`.
3. **Field values.** `effort` is one of low/medium/high/xhigh/max; `shell` is bash or
   powershell; `model` is a `/model` value or `inherit`; booleans use
   true/false/yes/no/on/off/1/0; `compatibility` is a string of at most 500 characters.
   FAIL on anything else.
4. **Name.** `name` (or the directory name, its default) has no zero-width or control
   characters and no `<` or `>` (FAIL). WARN if `name` differs from the directory name.
5. **Listing length.** The skill listing truncates `description` + `when_to_use` at
   1,536 characters: FAIL above that. WARN when `description` is missing or has no
   concrete trigger ("Use when ..."). `/skill-doctor` shows what the skill actually costs.
6. **Substitutions.** Claude Code replaces the dollar-brace form of these variables when
   the skill loads, everywhere in the file, and a backslash does not stop it. The
   `CLAUDE_SKILL_DIR` variable is valid in every skill; `CLAUDE_PLUGIN_ROOT` FAILs
   outside a plugin's `skills/`. Any other `CLAUDE_*` variable not in the documented set
   (`SESSION_ID`, `PROJECT_DIR`, `PLUGIN_DATA`, `EFFORT`, `SKILL_DIR`, `PLUGIN_ROOT`)
   FAILs. To mention a variable without expanding it, write its bare name, as this file
   does. WARN on any dollar sign followed by a digit, in prose or fences (shell
   positionals, awk fields, Perl captures, Swift closure shorthand, SQL placeholders,
   prices): when the skill is invoked with arguments, Claude Code replaces it with the
   argument at that 0-based index, even when a period follows, as in a price. A backslash
   before the dollar sign is not a reliable escape: the loader removes it whenever it
   passes an argument string, even an empty one, but leaves it when the skill is loaded
   with no argument value, and then the reader sees the backslash. Avoid the form: write `${1}`
   in shell, `$(1)` in awk, `${1}` or named captures in Perl, a named closure parameter in Swift,
   a driver's named placeholders in SQL, and a currency code for prices; move a snippet
   that needs the literal form into `references/`, which is not substituted. WARN on
   every exclamation mark placed directly before a backtick-quoted command: that command runs before the content
   reaches Claude, and the skill fails to load if it errors or Bash is denied.
7. **Location and precedence.** Enterprise beats personal (`~/.claude/skills/<name>/`),
   personal beats project (`.claude/skills/<name>/`), and a skill beats
   `.claude/commands/<name>.md`. WARN on any same-name copy in a higher-precedence
   location: the copy you are editing is shadowed. Nested `<subdir>/.claude/skills/`
   and root skills both load; plugin skills never collide (they are namespaced).
8. **Invocation flags.** `disable-model-invocation: true` together with
   `user-invocable: false` leaves no way to invoke the skill: FAIL. WARN when a skill
   with side effects (deploy, send, delete) lacks `disable-model-invocation: true`.
   `skillOverrides` in settings can change local skills; plugin skills are managed with `/plugin`.
9. **Fork.** `agent` or `background` without `context: fork` has no effect: FAIL.
   `context` other than `fork`: FAIL. `agent` must name an existing subagent type
   (a built-in type such as Explore, Plan or general-purpose — `/agents` lists every
   available type — or one in `.claude/agents/`, `~/.claude/agents/` or the plugin's
   `agents/`): FAIL otherwise. WARN on `context: fork` without `agent`.
10. **Plugin namespacing.** A plugin skill is invoked as `/<plugin>:<skill>`, where
    `<plugin>` is `name` in `.claude-plugin/plugin.json`. WARN on bare `/<skill>`
    references to plugin skills in the skill's own docs.

## Code Examples

```bash
SKILL_PATH=path/to/skill-dir
F="$SKILL_PATH/SKILL.md"
# 1-2. Frontmatter keys not in the documented list
awk 'NR==1 && /^---$/ {f=1; next} f && /^---$/ {exit} f' "$F" \
  | grep -oE '^[A-Za-z_-]+:' | tr -d ':' \
  | grep -vxE 'name|description|when_to_use|argument-hint|arguments|disable-model-invocation|user-invocable|allowed-tools|disallowed-tools|model|effort|context|agent|background|hooks|paths|shell|metadata|license|compatibility'
# 5. Approximate listing length (upper bound: includes key names and indentation)
awk 'NR==1 {next} /^---$/ {exit} /^[A-Za-z_-]+:/ {k=/^(description|when_to_use):/} k' "$F" | wc -c
# 6. Substitution tokens and load-time commands to review (\x60 is a backtick)
grep -nE '[$][{]CLAUDE_[A-Z_]+[}]|[$]ARGUMENTS|[$][0-9]' "$F"
grep -nP '(^|\s)!\x60[^\x60]+\x60' "$F"
# 7. Same-name copies that shadow or are shadowed
ls -d ~/.claude/skills/"$(basename "$SKILL_PATH")" .claude/skills/"$(basename "$SKILL_PATH")" \
  .claude/commands/"$(basename "$SKILL_PATH")".md 2>/dev/null
```

Slash command:

```
/agentic:skill-host-compat path/to/skill-dir
```

## Anti-Patterns

These fail the check:

```yaml
---
name: deploy-prod
version: 1.2.0                  # unknown field, ignored
origin: ECC                     # unknown top-level field; use metadata.origin
agent: Explore                  # no effect without context: fork
disable-model-invocation: true
user-invocable: false           # with the line above: nobody can invoke it
---
```

Do not use the `CLAUDE_PLUGIN_ROOT` variable in a personal or project skill; use
`CLAUDE_SKILL_DIR`. Do not treat "it parses as YAML" as passing: unknown keys
parse fine and are ignored.

## Best Practices

- Keep provenance in `metadata` (`metadata.origin`), not in new top-level keys.
- Reference bundled files through the `CLAUDE_SKILL_DIR` variable so the skill works from any location.
- Put trigger wording in `description` (or `when_to_use`) and keep the pair short.
- Run these checks before the repository's test suite when the change is a new skill.

## Related Skills

- `skill-comply` - runtime behavioral traces, not static compatibility
- (if the core plugin is installed) `core:skill-stocktake` - holistic audit of installed skills
- (if the core plugin is installed) `core:skill-scout` - search existing skills before creating a new one
