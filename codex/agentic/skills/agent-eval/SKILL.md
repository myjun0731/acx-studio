---
name: agent-eval
description: Head-to-head evaluation of Claude Code configurations (model, effort, plugins, skills, CLAUDE.md variants) on your own tasks, with pass rate, cost and time. Use when choosing a model or effort, or when a plugin, skill or CLAUDE.md change needs measured results rather than an impression.
license: MIT
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Agent Eval Skill

Compare Claude Code configurations head-to-head on reproducible tasks. "Is Opus worth it
here?" or "did this skill help?" usually gets answered on vibes; this skill measures it.

## When to Activate

- Choosing a model (`haiku`, `sonnet`, `opus`, `fable`) or an effort level for a workload
- Checking whether a plugin or skill change improves results (with vs. without)
- Comparing CLAUDE.md variants or plugin/skill sets on your own codebase
- Running regression checks after a model, plugin or CLAUDE.md update

## Choose a Path

| What changes | Path |
|---|---|
| A plugin or its skills | (a) `claude plugin eval` - built-in cases, graders, ablation, report |
| Model, effort, CLAUDE.md, plugin set, on real repo tasks judged by your tests | (b) headless harness below |

## (a) Plugin and Skill Changes: `claude plugin eval`

Cases live under the plugin's `evals/`: `evals/<case>/prompt.md` (frontmatter `model`,
`max_turns`, `timeout_seconds`, `tags`, `allowed_tools`) and graders in
`evals/<case>/graders/*.md` (types: `regex`, `tool_used`, `tool_order`, `file_exists`,
`llm`, `baseline`). MCP tools can be mocked in `evals/mocks/<server>/<tool>.md`.

```markdown
---
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill]
---

Add exponential backoff (max 3 retries) to src/http_client.py.
```

```bash
claude plugin eval init                      # propose cases (interview)
# With vs. without the plugin, reported as a score delta
claude plugin eval ./plugins/my-plugin --ablation with-without --runs 3 --max-cost-usd 5
# Model comparison is not built in: run once per model and compare the JSON
for m in sonnet opus; do
  claude plugin eval ./plugins/my-plugin --model "$m" --runs 3 --json "eval-$m.json"
done
```

Exit codes: 0 pass, 1 fail (a case below `--threshold`, default 1.0), 2 partial (for
example `--max-cost-usd` hit). `--judge-model` sets the model for `llm` graders. Each run
writes an HTML report. Reference: [plugin evals](https://code.claude.com/docs/en/plugins/plugin-evals).

## (b) Headless Harness for Configurations

Each run: fresh detached git worktree at a pinned `ref`, then
`claude -p <prompt> --output-format json --model <m> --effort <e> --max-turns N`,
then the task's `test_cmd`. It records pass (exit 0), `total_cost_usd` from the JSON
result, and wall-clock time. Tasks go in `tasks.json`:

```json
[
  {
    "id": "add-retry-logic",
    "repo": "./my-project",
    "ref": "abc1234",
    "prompt": "Add exponential backoff retry to all HTTP requests in src/http_client.py. Max 3 retries.",
    "test_cmd": "pytest tests/test_http_client.py -q",
    "timeout_seconds": 600
  }
]
```

```python
#!/usr/bin/env python3
"""Run every task x config x run; print pass rate, mean cost and mean time per config."""
import json, shutil, statistics, subprocess, sys, tempfile, time
from pathlib import Path

CONFIGS = [  # extra: more claude flags, e.g. ["--plugin-dir", "/abs/path/to/plugin"]
    {"name": "sonnet-high", "model": "sonnet", "effort": "high", "extra": []},
    {"name": "opus-high", "model": "opus", "effort": "high", "extra": []},
    {"name": "sonnet-alt-md", "model": "sonnet", "effort": "high", "extra": [],
     "claude_md": "variants/CLAUDE.alt.md"},  # copied over the worktree's CLAUDE.md
]
RUNS, MAX_TURNS = 3, 30
TOOLS = "Read,Edit,Write,Glob,Grep,Bash"


def run_once(task, cfg):
    repo = Path(task["repo"]).resolve()
    wt = Path(tempfile.mkdtemp(prefix="eval-")) / "wt"
    row = {"task": task["id"], "config": cfg["name"], "passed": False, "cost_usd": None, "seconds": 0.0}
    try:
        add = subprocess.run(["git", "-C", str(repo), "worktree", "add", "--detach", str(wt),
                              task.get("ref", "HEAD")], capture_output=True, text=True)
        if add.returncode != 0:  # bad ref or repo: record the failure, keep the run going
            return {**row, "error": add.stderr.strip()[:200]}
        if cfg.get("claude_md"):
            shutil.copyfile(cfg["claude_md"], wt / "CLAUDE.md")
        cmd = ["claude", "-p", task["prompt"], "--output-format", "json",
               "--model", cfg["model"], "--effort", cfg["effort"],
               "--max-turns", str(MAX_TURNS), *cfg["extra"], "--allowedTools", TOOLS]
        start, cost = time.monotonic(), None
        try:
            out = subprocess.run(cmd, cwd=wt, capture_output=True, text=True, encoding="utf-8",
                                 errors="replace", timeout=task.get("timeout_seconds", 600))
            cost = json.loads(out.stdout or "{}").get("total_cost_usd")
        except (subprocess.TimeoutExpired, json.JSONDecodeError):
            pass
        seconds = time.monotonic() - start
        # test_cmd comes from your own tasks.json and may use && or pipes
        try:
            test = subprocess.run(task["test_cmd"], shell=True, cwd=wt, capture_output=True,
                                  timeout=task.get("test_timeout_seconds", 900))
            passed = test.returncode == 0
        except subprocess.TimeoutExpired:
            passed = False
        return {**row, "passed": passed, "cost_usd": cost, "seconds": round(seconds, 1)}
    finally:
        subprocess.run(["git", "-C", str(repo), "worktree", "remove", "--force", str(wt)],
                       capture_output=True)
        shutil.rmtree(wt.parent, ignore_errors=True)


def main():
    tasks = json.loads(Path(sys.argv[1] if len(sys.argv) > 1 else "tasks.json").read_text())
    rows = [run_once(t, c) for t in tasks for c in CONFIGS for _ in range(RUNS)]
    Path("results.json").write_text(json.dumps(rows, indent=2))
    for cfg in CONFIGS:
        mine = [r for r in rows if r["config"] == cfg["name"]]
        costs = [r["cost_usd"] for r in mine if r["cost_usd"] is not None]
        print(f'{cfg["name"]:16} pass {sum(r["passed"] for r in mine)}/{len(mine)}  '
              f'cost ${statistics.mean(costs) if costs else 0:.3f}  '
              f'time {statistics.mean(r["seconds"] for r in mine):.0f}s')


if __name__ == "__main__":
    main()
```

Run it with `python3 harness.py tasks.json`. To vary plugins or skills, add
`"--plugin-dir", "<abs path>"` to a config's `extra`. Your user-level `~/.claude/`
settings and CLAUDE.md apply to every config alike; keep them unchanged during a comparison.

## Judging

Only `test_cmd` decides pass: exit code 0. Use deterministic commands (tests, build, a
grep). For rubric-style judging of plugin behavior, use path (a) and its `llm` graders.

## Best Practices

- **Start with 3-5 tasks** from your real workload, not toy examples
- **Run at least 3 trials** per config; runs are non-deterministic
- **Pin `ref`** so results are reproducible across days
- **Change one variable per config** (model, effort, plugin set or CLAUDE.md), not several
- **Track cost alongside pass rate**; a 95% config at 10x the cost may not be the right choice
- **Cap spend**: `--max-cost-usd` in path (a); `MAX_TURNS`, `RUNS` and timeouts in path (b)
- **Version your task files** - they are test fixtures, treat them as code
