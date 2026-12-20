---
name: dmux-workflows
description: Parallel Claude Code sessions with dmux (a tmux pane manager that gives each pane its own git worktree), compared with Claude Code's native options - worktree sessions, worktree subagents, background sessions and agent teams. Use when splitting work across several Claude Code sessions at once.
metadata:
  hosts: [claude]
  origin: ECC
---

# dmux Workflows

Run several Claude Code sessions side by side with dmux, a tmux pane manager for coding agents, or with Claude Code's own parallel features.

## When to Activate

- Running multiple Claude Code sessions in parallel
- Choosing between dmux and native Claude Code parallelism (worktrees, subagents, background sessions, agent teams)
- Complex tasks that benefit from divide-and-conquer parallelism
- User says "run in parallel", "split this work", "use dmux", or "multi-agent"

## What is dmux

dmux is a tmux-based tool that manages agent panes. Its README lists Claude Code among the supported agents; this skill uses only Claude Code panes.
- Press `n` to create a new pane: dmux creates a git worktree and branch for it and starts the agent with your prompt
- Press `m` to open the pane menu and choose **Merge** to bring the pane's branch back into your main branch
- Other keys: `t` terminal pane, `j`/`Enter` jump to pane, `f` browse the pane's worktree, `x` close pane, `s` settings, `q` quit

**Install:** review the package first, then `npm install -g dmux` and run `dmux` from your project directory. See [github.com/standardagents/dmux](https://github.com/standardagents/dmux).

## Quick Start

```bash
# Start dmux from the repo root
dmux

# Create Claude Code panes (press 'n', then type the prompt)
# Pane 1: "Implement the auth middleware in src/auth/"
# Pane 2: "Write tests for the user service"
# Pane 3: "Update API documentation"

# Each pane is its own Claude Code session in its own worktree
# Press 'm' on a finished pane and choose Merge
```

## dmux vs Native Claude Code Parallelism

| Option | How | Isolation | Best for |
|--------|-----|-----------|----------|
| **dmux** | `dmux`, then `n` per pane | Worktree + branch per pane | Watching many interactive sessions in one tmux layout, with a merge menu |
| **Worktree session** | `claude --worktree <name>` (`-w`); add `--tmux` for a tmux session | `.claude/worktrees/<name>/` on branch `worktree-<name>` | A few long-lived parallel sessions without extra tooling |
| **Worktree subagent** | Subagent with `isolation: worktree` in its frontmatter | Own worktree, result returns to the caller | Programmatic fan-out inside one session |
| **Background session** | `claude --bg "<prompt>"`; monitor with `claude agents` (agent view) | Moves into its own worktree before its first edit (unless `worktree.bgIsolation` is `"none"`) | Fire-and-forget tasks you check on later |
| **Agent team** (experimental) | `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`, then ask for teammates | Own context, **shared** working directory | Work where teammates must message each other and share a task list |

Notes:
- Agent teams are off by default, not available in `-p`, and teammates share one checkout, so give each teammate different files. With the `teammateMode` setting at `"auto"`, teammates open in split panes inside tmux or iTerm2.
- A `.worktreeinclude` file copies gitignored files (such as `.env`) into new worktrees.

## Workflow Patterns

### Pattern 1: Research + Implement

Split research and implementation into parallel tracks:

```
Pane 1 (Research): "Research best practices for rate limiting in Node.js.
  Check current libraries, compare approaches, and write findings to
  /tmp/rate-limit-research.md"

Pane 2 (Implement): "Implement rate limiting middleware for our Express API.
  Start with a basic token bucket, we'll refine after research completes."

# After Pane 1 completes, paste or @-reference its findings in Pane 2
```

### Pattern 2: Multi-File Feature

Parallelize work across independent files:

```
Pane 1: "Create the database schema and migrations for the billing feature"
Pane 2: "Build the billing API endpoints in src/api/billing/"
Pane 3: "Create the billing dashboard UI components"

# Merge all, then do integration in main pane
```

### Pattern 3: Test + Fix Loop

Run tests in one pane, fix in another:

```
Pane 1 (Watcher, terminal pane via 't'): run the test suite in watch mode

Pane 2 (Fixer): "Fix failing tests based on the test watcher output"
```

### Pattern 4: Model and Effort per Pane

Match model and effort to the task. dmux starts each pane's session itself, so set them inside the pane: `/effort` and `/model` open pickers where `s` switches the current session only; typing the value directly (`/effort <level>`, `/model <name>`) also saves it as your default for new sessions.

```
Pane 1 (/model -> opus, /effort high): "Review the security of the auth module"
Pane 2 (/model -> sonnet):             "Refactor the utility functions for performance"
Pane 3 (/model -> haiku, /effort low): "Update the changelog and README for the new flags"
```

Without dmux, pass the flags at launch:

```bash
# One terminal each
claude -w sec-review --tmux --model opus --effort high
claude -w refactor-utils --tmux --model sonnet
```

### Pattern 5: Code Review Pipeline

Parallel review perspectives:

```
Pane 1: "Review src/api/ for security vulnerabilities"
Pane 2: "Review src/api/ for performance issues"
Pane 3: "Review src/api/ for test coverage gaps"

# Merge all reviews into a single report
```

For review-only work an agent team is a good fit: the reviewers can challenge each other's findings before the lead writes the report.

## Best Practices

1. **Independent tasks only.** Don't parallelize tasks that depend on each other's output.
2. **Clear boundaries.** Each pane should work on distinct files or concerns.
3. **Merge strategically.** Review pane output before merging to avoid conflicts.
4. **Rely on worktrees.** dmux and `claude --worktree` already isolate each session; agent teammates do not, so split their files.
5. **Resource awareness.** Each pane is a full Claude Code session using tokens. Keep total panes under 5-6 and put routine panes on cheaper models.

## Git Worktree Integration

dmux creates a worktree per pane. For manual control, use Claude Code's worktree flag instead of raw `git worktree`:

```bash
# One isolated session per feature, each in its own tmux session (one terminal each)
claude -w feature-auth --tmux
claude -w feature-billing --tmux

# Branches are worktree-feature-auth and worktree-feature-billing
git merge worktree-feature-auth
git merge worktree-feature-billing
```

## Complementary Tools

| Tool | What It Does | When to Use |
|------|-------------|-------------|
| **dmux** | tmux pane management with per-pane worktrees | Many visible interactive sessions |
| **`claude --worktree` / `--tmux`** | Native isolated session | A few parallel sessions, no extra install |
| **Subagents (Agent tool)** | In-session workers, optionally `isolation: worktree` | Programmatic parallelism within a session |
| **`claude --bg` + `claude agents`** | Background sessions and agent view | Dispatch and monitor unattended tasks |
| **Agent teams** | Lead + teammates with messaging and a shared task list | Coordinated, discussion-heavy work |

## Troubleshooting

- **Pane not responding:** Switch to the pane directly or inspect it with `tmux capture-pane -pt <session>:0.<pane-index>`.
- **Merge conflicts:** Keep each pane on distinct files; resolve in the main pane before merging the next branch.
- **High token usage:** Reduce the number of parallel panes or move routine panes to `haiku`/`sonnet`.
- **tmux not found:** Install with `brew install tmux` (macOS) or `apt install tmux` (Linux).
