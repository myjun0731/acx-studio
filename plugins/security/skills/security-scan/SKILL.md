---
name: security-scan
description: Scan your Claude Code configuration (.claude/ directory) for security vulnerabilities, misconfigurations, and injection risks using AgentShield. Use when auditing a .claude/ directory — CLAUDE.md, settings.json, MCP servers, hooks, or agent definitions.
metadata:
  hosts: [claude]
  origin: ECC
---

# Security Scan Skill

> **Requires:** the AgentShield CLI (`ecc-agentshield` on npm, https://github.com/affaan-m/agentshield). `npx` downloads and runs it — pin a version (`npx ecc-agentshield@<version>`) if you need reproducible scans. It is a standalone tool; the ECC harness is not needed.

Audit your Claude Code configuration for security issues using [AgentShield](https://github.com/affaan-m/agentshield).

## When to Activate

- Setting up a new Claude Code project
- After modifying `.claude/settings.json`, `CLAUDE.md`, or MCP configs
- Before committing configuration changes
- When onboarding to a new repository with existing Claude Code configs
- Periodic security hygiene checks

## What It Scans

| File | Checks |
|------|--------|
| `CLAUDE.md` | Hardcoded secrets, auto-run instructions, prompt injection patterns |
| `settings.json` | Overly permissive allow lists, missing deny lists, dangerous bypass flags |
| `mcp.json` | Risky MCP servers, hardcoded env secrets, npx supply chain risks |
| `hooks/` | Command injection via interpolation, data exfiltration, silent error suppression |
| `agents/*.md` | Unrestricted tool access, prompt injection surface, missing model specs |

## Prerequisites

AgentShield must be installed or run through `npx`. Check and install if needed:

```bash
agentshield --version   # installed globally?
npm install -g ecc-agentshield   # provides the 'agentshield' command
npx ecc-agentshield scan --path .   # or run without installing
```

## Usage

### Basic Scan

Without `--path`, AgentShield scans `./.claude` if it exists, otherwise `~/.claude`, otherwise the current directory:

```bash
# Scan ./.claude if present, otherwise ~/.claude
npx ecc-agentshield scan

# Always scan this project
npx ecc-agentshield scan --path .

# Scan a specific path
npx ecc-agentshield scan --path /path/to/.claude

# Scan with minimum severity filter
npx ecc-agentshield scan --min-severity medium
```

### Output Formats

```bash
# Terminal output (default) — colored report with grade
npx ecc-agentshield scan

# JSON — for CI/CD integration
npx ecc-agentshield scan --format json

# Markdown — for documentation
npx ecc-agentshield scan --format markdown

# HTML — self-contained dark-theme report
npx ecc-agentshield scan --format html > security-report.html
```

### Auto-Fix

Apply safe fixes automatically (only fixes marked as auto-fixable). `--fix` rewrites files in the scanned target, so always pass an explicit `--path` to the project:

```bash
# Fix this project only
npx ecc-agentshield scan --path . --fix
```

Without `--path`, a directory with no `./.claude` falls back to `~/.claude`, and `--fix` then edits the user's global settings and `CLAUDE.md` instead of the project's. Never run `--fix` against `~/.claude` (with or without `--path`) unless the user has explicitly confirmed that they want their home configuration changed.

This will:
- Replace hardcoded secrets with environment variable references
- Tighten wildcard permissions to scoped alternatives
- Never modify manual-only suggestions

### Opus Deep Analysis (--opus)

Run the adversarial three-agent pipeline for deeper analysis. It uses `claude-opus-5` by default and is billed to your `ANTHROPIC_API_KEY`:

```bash
# Requires ANTHROPIC_API_KEY
export ANTHROPIC_API_KEY=your-key
npx ecc-agentshield scan --path . --opus --stream
```

Pass `--path` here too: `--opus` sends the full content of every scanned file to the API. Without `--path`, a directory with no `./.claude` falls back to `~/.claude`, so the user's global `CLAUDE.md`, `settings.json` (which can hold `env` tokens) and other home configuration would be uploaded and billed. Never run `--opus` against `~/.claude` unless the user has explicitly confirmed it.

This runs:
1. **Attacker (Red Team)** — finds attack vectors
2. **Defender (Blue Team)** — recommends hardening
3. **Auditor (Final Verdict)** — synthesizes both perspectives

### Initialize Secure Config

Scaffold a new secure `.claude/` configuration from scratch:

```bash
npx ecc-agentshield init
```

Creates:
- `settings.json` with scoped permissions and deny list
- `CLAUDE.md` with security best practices
- `mcp.json` placeholder

### GitHub Action

Add to your CI pipeline:

```yaml
- uses: affaan-m/agentshield@v1
  with:
    path: '.'
    min-severity: 'medium'
    fail-on-findings: true
```

## Severity Levels

| Grade | Score | Meaning |
|-------|-------|---------|
| A | 90-100 | Secure configuration |
| B | 75-89 | Minor issues |
| C | 60-74 | Needs attention |
| D | 40-59 | Significant risks |
| F | 0-39 | Critical vulnerabilities |

## Interpreting Results

### Critical Findings (fix immediately)
- Hardcoded API keys or tokens in config files
- `Bash(*)` in the allow list (unrestricted shell access)
- Command injection in hooks via `${file}` interpolation
- Shell-running MCP servers

### High Findings (fix before production)
- Auto-run instructions in CLAUDE.md (prompt injection vector)
- Missing deny lists in permissions
- Agents with unnecessary Bash access

### Medium Findings (recommended)
- Silent error suppression in hooks (`2>/dev/null`, `|| true`)
- Missing PreToolUse security hooks
- `npx -y` auto-install in MCP server configs

### Info Findings (awareness)
- Missing descriptions on MCP servers
- Prohibitive instructions correctly flagged as good practice

## Links

- **GitHub**: [github.com/affaan-m/agentshield](https://github.com/affaan-m/agentshield)
- **npm**: [npmjs.com/package/ecc-agentshield](https://www.npmjs.com/package/ecc-agentshield)
