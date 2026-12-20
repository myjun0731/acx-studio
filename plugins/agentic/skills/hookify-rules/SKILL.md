---
name: hookify-rules
description: Create and configure hookify rules — markdown files with YAML frontmatter that match bash, file, prompt, or stop events and warn or block. Use when creating a hookify rule, writing hook rule syntax, configuring hookify, or adding guardrails that block dangerous commands or .env edits.
metadata:
  hosts: [claude]
---

# Writing Hookify Rules

## Overview

> **Requirement:** these rules are evaluated by the official `hookify` plugin
> (claude-plugins-official). Install and enable it first; it runs its hooks with
> `python3`. Without that plugin, rule files are ignored and the commands below
> do not exist.

Hookify rules are markdown files with YAML frontmatter that define patterns to watch for and messages to show when those patterns match. Rules are stored in `.claude/hookify.{rule-name}.local.md` files.

## Rule File Format

### Basic Structure

```markdown
---
name: rule-identifier
enabled: true
event: bash|file|stop|prompt|all
pattern: regex-pattern-here
---

Message shown when this rule triggers (to the user; on a stop-event block, also to Claude).
Can include markdown formatting, warnings, suggestions, etc.
```

### Frontmatter Fields

| Field | Required | Values | Description |
|-------|----------|--------|-------------|
| name | Yes | kebab-case string | Unique identifier (verb-first: warn-*, block-*, require-*) |
| enabled | Yes | true/false | Toggle without deleting |
| event | Yes | bash/file/stop/prompt/all | Which hook event triggers this |
| action | No | warn/block | warn (default) shows message; block prevents operation |
| pattern | Yes* | regex string | Pattern to match (*or use conditions for complex rules) |

### Advanced Format (Multiple Conditions)

```markdown
---
name: warn-env-api-keys
enabled: true
event: file
conditions:
  - field: file_path
    operator: regex_match
    pattern: \.env$
  - field: new_text
    operator: contains
    pattern: API_KEY
---

You're adding an API key to a .env file. Ensure this file is in .gitignore!
```

**Condition fields by event:**
- bash: `command`
- file: `file_path`, `new_text`, `old_text`, `content`
- prompt: `user_prompt`
- stop: `reason`, `transcript` (full transcript text read from `transcript_path`)

**Operators:** `regex_match`, `contains`, `equals`, `not_contains`, `starts_with`, `ends_with`

All conditions must match for rule to trigger.

## Event Type Guide

### bash Events
Match Bash command patterns:
- Dangerous commands: `rm\s+-rf`, `dd\s+if=`, `mkfs`
- Privilege escalation: `sudo\s+`, `su\s+`
- Permission issues: `chmod\s+777`

### file Events
Match Edit/Write operations:
- Debug code: `console\.log\(`, `debugger`
- Security risks: `eval\(`, `innerHTML\s*=`
- Sensitive files: `\.env$`, `credentials`, `\.pem$`

### stop Events
Completion checks and reminders. Pattern `.*` matches always.

### prompt Events
Match user prompt content for workflow enforcement.

## Pattern Writing Tips

### Regex Basics
- Escape special chars: `.` to `\.`, `(` to `\(`
- `\s` whitespace, `\d` digit, `\w` word char
- `+` one or more, `*` zero or more, `?` optional
- `|` OR operator

### Common Pitfalls
- **Too broad**: `log` matches "login", "dialog" — use `console\.log\(`
- **Too specific**: `rm -rf /tmp` — use `rm\s+-rf`
- **YAML escaping**: Use unquoted patterns; quoted strings need `\\s`

### Testing
```bash
python3 -c "import re; print(re.search(r'your_pattern', 'test text'))"
```

Avoid nested quantifiers such as `(a+)+`. Rules run synchronously in the hook
path, so a catastrophic-backtracking pattern stalls every matching tool call.

## Runtime Behavior

- `warn` shows the message to the user (as a hook `systemMessage`); Claude does not see it and the call goes ahead.
- `block` denies matching Bash, Write or Edit calls before execution; the rule text is shown to the user, and Claude sees only a generic denial.
- On stop events, `block` returns `decision: block` with the message as `reason`, so Claude sees it and keeps working.
- On prompt events, the hookify plugin does not block: a `block` rule only shows its message to the user.

## File Organization

- **Location**: `.claude/` directory in project root
- **Naming**: `.claude/hookify.{descriptive-name}.local.md`
- **Gitignore**: Add `.claude/*.local.md` to `.gitignore`

## Commands (from the hookify plugin)

- With Hookify installed, use its rule creation command. Otherwise draft the rule as Markdown and report that enforcement is unavailable.
- List rule files and inspect their frontmatter.
- Toggle individual rules through the installed plugin settings.
- Consult the installed Hookify plugin help for supported commands.

## Quick Reference

Minimum viable rule:
```markdown
---
name: my-rule
enabled: true
event: bash
pattern: dangerous_command
---
Warning message here
```
