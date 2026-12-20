# Hook Integration for Session-Stop Self-Evaluation

Add this hook to your Claude Code settings (for example `.claude/settings.json`) to remind the agent to self-evaluate before it finishes (the hook injects a reminder; it does not run the evaluator automatically). Plain `echo` output from a `Stop` hook never reaches Claude, so the hook prints JSON with `hookSpecificOutput.additionalContext`, and skips itself when `stop_hook_active` is `true` so it fires only once per stop:

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "python3 -c \"import json,sys; d=json.load(sys.stdin); d.get('stop_hook_active') or print(json.dumps({'hookSpecificOutput': {'hookEventName': 'Stop', 'additionalContext': '[Self-Eval] Before finishing, consider running agent-self-evaluation to rate your output.'}}))\""
          }
        ]
      }
    ]
  }
}
```

`Stop` events do not require a `matcher` field. A settings.json matcher group takes only `matcher` (optional here) and `hooks`; there is no per-group `description` field (a top-level `description` exists only in a plugin's `hooks/hooks.json`).

## Integration with the Python Evaluator

The bundled `scripts/evaluate.py` script can be used as a standalone tool. Replace `<skill dir>` with the skill's base directory (the folder that contains SKILL.md, shown when the skill loads), so the command ends in `<skill dir>/scripts/evaluate.py`; the plugin variables are not set in Bash or your shell.

```bash
# Pipe agent output directly
echo "Your agent response here" | python3 "<skill dir>/scripts/evaluate.py"

# From files
python3 "<skill dir>/scripts/evaluate.py" --task task.txt --output response.txt
```

To integrate it into hooks, capture the last agent output to a file first, then run the evaluator. For lightweight reminders after shell-based verification, use a simple supported matcher string:

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "if": "Bash(npm test *)",
            "command": "echo '{\"hookSpecificOutput\":{\"hookEventName\":\"PostToolUse\",\"additionalContext\":\"[Self-Eval] If this command completed verification for a non-trivial task, consider running agent-self-evaluation.\"}}'"
          }
        ]
      }
    ]
  }
}
```

Plain stdout from a `PostToolUse` hook is not shown to Claude, so the reminder goes in `hookSpecificOutput.additionalContext`. The optional `if` field takes one permission rule (here `Bash(npm test *)`) so the hook runs only after test commands; add one handler per command pattern (`pytest *`, `go test *`) you want to cover.

These hooks are opt-in. Add them to your local Claude Code settings if you want automated evaluation prompts.

## Manual Usage (Recommended)

The most reliable approach is manual invocation — the agent runs self-evaluation as part of its workflow when the `agent-self-evaluation` skill is active, without requiring hook configuration. The skill's "When to Activate" section already covers trigger conditions (multi-file changes, debugging sessions, design documents).
