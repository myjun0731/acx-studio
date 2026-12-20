#!/usr/bin/env python
"""Claude Code status line: model, folder, git branch, context.
stdin and the git output are decoded as UTF-8 whatever the console code page is, so a non-ASCII folder, model or
branch name (cp949 consoles) neither blanks the line nor leaks a traceback."""
import sys, json, os, subprocess

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

def main():
    try:
        d = json.loads(sys.stdin.buffer.read().decode("utf-8", "replace"))
    except Exception:
        print("claude"); return
    obj = lambda v: v if isinstance(v, dict) else {}  # odd-typed input must not blank the status line
    d = obj(d)
    model = obj(d.get("model")).get("display_name") or "?"
    ws = obj(d.get("workspace"))
    cwd = next((c for c in (ws.get("current_dir"), d.get("cwd")) if isinstance(c, str) and c), None) or os.getcwd()
    base = os.path.basename(cwd.rstrip("/\\")) or cwd
    branch = ""
    try:
        r = subprocess.run(["git", "-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           stdin=subprocess.DEVNULL, timeout=2)
        if r.returncode == 0:
            branch = r.stdout.strip()
    except Exception:
        pass
    # context window usage (when present; null early in the session)
    ctx = ""
    try:
        used = obj(d.get("context_window")).get("used_percentage")
        if used is not None:
            ctx = f"🧠 {int(used)}%"
    except Exception:
        pass
    # cost and changed lines (when present)
    cost = obj(d.get("cost"))
    money = ""
    try:
        usd = cost.get("total_cost_usd")
        if usd is not None:
            money = f"💰 ${usd:.2f}"
    except Exception:
        pass
    lines = ""
    try:
        add = cost.get("total_lines_added")
        rem = cost.get("total_lines_removed")
        if add or rem:
            lines = f"±{int(add or 0)}/{int(rem or 0)}"
    except Exception:
        pass
    parts = [f"⚡ {model}", f"📁 {base}"]
    if branch:
        parts.append(f"🌿 {branch}")
    if ctx:
        parts.append(ctx)
    if money:
        parts.append(money)
    if lines:
        parts.append(lines)
    print("   ".join(parts))

if __name__ == "__main__":
    main()
