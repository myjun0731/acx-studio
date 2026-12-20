# 1. Sequential Pipeline (`claude -p`) — details

Moved from SKILL.md. Core pipeline script, permission flags, and variations (model routing, context via files, read/write split).

### Core Insight

> If you can't figure out a loop like this, it means you can't even drive the LLM to fix your code in interactive mode.

The `claude -p` flag runs Claude Code non-interactively with a prompt, exits when done. Chain calls to build a pipeline:

```bash
#!/bin/bash
# daily-dev.sh — Sequential pipeline for a feature branch

set -e

# In a Manual-mode `claude -p` run, any call that needs approval (Edit/Write,
# most Bash) is denied, so a step without permission flags can only read.
WRITE=(--permission-mode acceptEdits --allowedTools "Bash(npm *),Bash(npx *)")

# Step 1: Implement the feature
claude -p "Read the spec in docs/auth-spec.md. Implement OAuth2 login in src/auth/. Write tests first (TDD). Do NOT create any new documentation files." "${WRITE[@]}"

# Step 2: De-sloppify (cleanup pass)
claude -p "Review all uncommitted changes in the working tree (git status and git diff, including new untracked files). Remove any unnecessary type tests, overly defensive checks, or testing of language features (e.g., testing that TypeScript generics work). Keep real business logic tests. Run the test suite after cleanup." "${WRITE[@]}"

# Step 3: Verify
claude -p "Run the full build, lint, type check, and test suite. Fix any failures. Do not add new features." "${WRITE[@]}"

# Step 4: Commit
claude -p "Stage the changes from the previous steps and create a conventional commit. Use 'feat: add OAuth2 login flow' as the message." \
  --allowedTools "Bash(git status *),Bash(git diff *),Bash(git add *),Bash(git commit *)"
```

Adjust the `Bash(...)` rules to your toolchain, or use `--permission-mode auto` to let the classifier review each action. A denied call does not fail the run, so `set -e` will not catch a step that was silently blocked.

### Variations

**With model routing:**
```bash
# Research with Opus (deep reasoning)
claude -p --model opus --permission-mode acceptEdits "Analyze the codebase architecture and write a plan for adding caching to docs/caching-plan.md..."

# Implement with Sonnet (fast, capable)
claude -p --model sonnet --permission-mode acceptEdits "Implement the caching layer according to the plan in docs/caching-plan.md..."

# Review with Opus (thorough)
claude -p --model opus "Review all changes for security issues, race conditions, and edge cases..."
```

**With environment context:**
```bash
# Pass context via files, not prompt length
echo "Focus areas: auth module, API rate limiting" > .claude-context.md
claude -p "Read .claude-context.md for priorities. Work through them in order."
rm .claude-context.md
```

**With `--allowedTools` restrictions:**
```bash
# Read-only analysis pass
claude -p "Audit this codebase for security vulnerabilities..." --allowedTools "Read,Grep,Glob"

# Write-only implementation pass
claude -p "Implement the fixes from security-audit.md..." --allowedTools "Read,Write,Edit,Bash"
```
