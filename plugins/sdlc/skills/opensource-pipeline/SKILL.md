---
name: opensource-pipeline
description: "Open-source pipeline: fork, sanitize, and package private projects for public release (forker, sanitizer, packager stages). Use for '/sdlc:opensource-pipeline', 'open source this', 'make this public', 'prepare for open source', or when a private project must be stripped of secrets and published."
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Open-Source Pipeline Skill

Safely open-source any project through a 3-stage pipeline: **Fork** (strip secrets) → **Sanitize** (verify clean) → **Package** (CLAUDE.md + setup.sh + README).

Each stage runs as a `general-purpose` subagent whose prompt in the stage instructions carries the stage's job.
There are no dedicated forker / sanitizer / packager agents to install; keep the prompts complete,
because the report formats they define are the gates this pipeline checks.

## When to Activate

- User says "open source this project" or "make this public"
- User wants to prepare a private repo for public release
- User needs to strip secrets before pushing to GitHub
- User invokes `/sdlc:opensource-pipeline fork`, `/sdlc:opensource-pipeline verify`, or `/sdlc:opensource-pipeline package`

## Commands

| Command | Action |
|---------|--------|
| `/sdlc:opensource-pipeline fork PROJECT` | Full pipeline: fork + sanitize + package |
| `/sdlc:opensource-pipeline verify PROJECT` | Run sanitizer on existing repo |
| `/sdlc:opensource-pipeline package PROJECT` | Generate CLAUDE.md + setup.sh + README |
| `/sdlc:opensource-pipeline list` | Show all staged projects |
| `/sdlc:opensource-pipeline status PROJECT` | Show reports for a staged project |

## Protocol

### /sdlc:opensource-pipeline fork PROJECT

**Full pipeline — the main workflow.**

#### Step 1: Gather Parameters

Resolve the project path. If PROJECT contains `/`, treat as a path (absolute or relative). Otherwise check: current working directory, `$HOME/PROJECT`, then ask the user.

```
SOURCE_PATH="<resolved absolute path>"
PROJECT_NAME="$(basename "$SOURCE_PATH")"   # override with the chosen GitHub repo name if the user gives one
STAGING_PATH="$HOME/opensource-staging/${PROJECT_NAME}"
```

Check for a secret scanner before forking: `command -v gitleaks || command -v trufflehog`. If
neither is found, ask the user to install one (gitleaks or TruffleHog) before going on. The
sanitizer stage FAILs without it, and a missing scanner is not something a fix/re-scan retry can
clear. The same holds for `/sdlc:opensource-pipeline verify`.

Ask the user:
1. "Which project?" (if not found)
2. "License? (MIT / Apache-2.0 / GPL-3.0 / BSD-3-Clause)"
3. "GitHub org or username?" (default: detect via `gh api user -q .login`)
4. "GitHub repo name?" (default: project name)
5. "Description for README?" (analyze project for suggestion)

#### Step 2: Create Staging Directory

```bash
mkdir -p $HOME/opensource-staging/
```

#### Steps 3 through 5b

Read [the complete stage instructions](references/pipeline-stages.md) before continuing. Execute Steps 3, 4, 5 and 5b in order with the full prompts and all gates. Stop if the instructions are unavailable or any gate fails. Only proceed to Step 6 with the commit that passed re-verification in Step 5b.

#### Step 6: Final Review

Present to user:
```
Open-Source Fork Ready: {PROJECT_NAME}

Location: {STAGING_PATH}
License: {license}
Files generated:
  - CLAUDE.md
  - setup.sh (executable)
  - README.md
  - LICENSE
  - CONTRIBUTING.md
  - .env.example ({N} variables)

Sanitization: {sanitization_verdict} (scanned after packaging, on the commit that will be pushed)

Next steps:
  1. Review: cd {STAGING_PATH}
  2. Publish: approve Step 7 (gated gh repo create --source=. --push)

Proceed with GitHub creation? (yes/no/review first)
```

#### Step 7: GitHub Publish (on user approval)

Push only the commit the sanitizer passed. If the tree or the commit changed since Step 5b (for
example the user edited files after "review first" and amended), go back to Step 5b instead of
pushing. The two generated reports may remain untracked even when a source `.gitignore` negates
their names. Allow only those two untracked files; a report in the index or scanned commit, or any
other worktree change, still stops publication.

```bash
cd "{STAGING_PATH}"
test -z "$(git ls-files -- FORK_REPORT.md SANITIZATION_REPORT.md)" \
  && test -z "$(git ls-tree -r --name-only HEAD -- FORK_REPORT.md SANITIZATION_REPORT.md)" \
  && test -z "$(git status --porcelain --untracked-files=all -- . ':(exclude)FORK_REPORT.md' ':(exclude)SANITIZATION_REPORT.md')" \
  && test "$(git rev-list --count HEAD)" = 1 \
  && test "$(git rev-parse HEAD)" = "{SCANNED_COMMIT}" \
  || { echo "Uncommitted changes, extra commits, or HEAD is not the scanned commit: return to Step 5b" >&2; exit 1; }
gh repo create "{github_org}/{github_repo}" --public --source=. --push --description "{description}"
```

---

### /sdlc:opensource-pipeline verify PROJECT

Read [Step 4 in the stage instructions](references/pipeline-stages.md) for the required prompt, report format and gates. Run sanitizer independently. Resolve path: if PROJECT contains `/`, treat as a path. Otherwise check `$HOME/opensource-staging/PROJECT`, then `$HOME/PROJECT`, then current directory. Check for a secret scanner first, as in Step 1 of `fork`.

```
Agent(
  subagent_type="general-purpose",
  prompt="Verify sanitization of: {resolved_path}. Read ${CLAUDE_PLUGIN_ROOT}/skills/opensource-pipeline/references/sanitizer-protocol.md and run all 7 scan categories exactly as in the Step 4 sanitizer prompt (same report format, same Unreadable Files section) and generate SANITIZATION_REPORT.md."
)
```

There is no confirmation gate here. Show the user the report, including the `## Unreadable Files`
count and tally. When the count is above zero, point them at `{resolved_path}.UNREADABLE_FILES.txt`
and do not read or print it.

---

### /sdlc:opensource-pipeline package PROJECT

Read [Step 5 in the stage instructions](references/pipeline-stages.md) for the complete packaging prompt and constraints.

Run packager independently. Ask for "License?" and "Description?", then:

```
Agent(
  subagent_type="general-purpose",
  prompt="Package: {resolved_path} ... (same job and constraints as the Step 5 packager prompt)"
)
```

---

### /sdlc:opensource-pipeline list

```bash
ls -d $HOME/opensource-staging/*/
```

Show each project with pipeline progress (FORK_REPORT.md, SANITIZATION_REPORT.md, CLAUDE.md presence).

---

### /sdlc:opensource-pipeline status PROJECT

```bash
cat $HOME/opensource-staging/${PROJECT}/SANITIZATION_REPORT.md
cat $HOME/opensource-staging/${PROJECT}/FORK_REPORT.md
```

## Staging Layout

```
$HOME/opensource-staging/
  my-project/
    FORK_REPORT.md           # From forker stage
    SANITIZATION_REPORT.md   # From sanitizer stage
    CLAUDE.md                # From packager stage
    setup.sh                 # From packager stage
    README.md                # From packager stage
    .env.example             # From forker stage
    ...                      # Sanitized project files
  my-project.UNREADABLE_FILES.txt   # From sanitizer stage, only when files could not be read
```

## Anti-Patterns

- **Never** push to GitHub without user approval
- **Never** skip the sanitizer — it is the safety gate
- **Never** proceed after a sanitizer FAIL without fixing all critical findings
- **Never** push with uncommitted changes or more than one commit: the push sends commits, so unfolded fixes are not published and the original secret is
- **Never** leave `.env`, `*.pem`, or `credentials.json` in the staging directory

## Best Practices

- Always run the full pipeline (fork → sanitize → package) for new releases
- The staging directory persists until explicitly cleaned up — use it for review
- After any manual fix, fold it into the single commit and re-run the sanitizer before publishing
- Parameterize secrets rather than deleting them — preserve project functionality

## Related Skills

See (if the security plugin is installed) `security:security-review` for secret detection patterns used by the sanitizer.
