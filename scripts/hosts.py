#!/usr/bin/env python3
"""Write or check `metadata.hosts` in every skill's SKILL.md front matter (design D3, D6; M2).

  python scripts/hosts.py          # write: [claude] for scripts/data/hosts-claude-only.json, else [claude, codex]
  python scripts/hosts.py --check  # exit 1 when a skill's hosts value is missing or differs

Only the `hosts:` line under `metadata:` is touched. A skill without a `metadata:` block gets one at the end of the
front matter. plugins/allinone is skipped (it carries no skills of its own).
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FM = re.compile(r"\A(---[ \t]*\r?\n)(.*?)(\r?\n---[ \t]*(?:\r?\n|\Z))", re.S)


def expected():
    data = json.loads((ROOT / "scripts" / "data" / "hosts-claude-only.json").read_text(encoding="utf-8"))
    claude_only = {e["path"] for e in data["claudeOnly"]}
    out = {}
    for skill in sorted((ROOT / "plugins").glob("*/skills/*/SKILL.md")):
        rel = skill.parent.relative_to(ROOT).as_posix()
        if rel.startswith("plugins/allinone/"):
            continue
        out[skill] = "[claude]" if rel in claude_only else "[claude, codex]"
    missing = claude_only - {s.parent.relative_to(ROOT).as_posix() for s in out}
    if missing:
        sys.exit(f"hosts-claude-only.json names skills that do not exist: {sorted(missing)}")
    return out


def current(body):
    m = re.search(r"^metadata:[ \t]*\r?\n((?:[ \t]+.*\r?\n?)*)", body, re.M)
    if not m:
        return None
    h = re.search(r"^[ \t]+hosts:[ \t]*(.*?)[ \t]*$", m.group(1), re.M)
    return h.group(1) if h else None


def rewrite(body, value):
    nl = "\r\n" if "\r\n" in body else "\n"
    m = re.search(r"^metadata:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)", body, re.M)
    if not m:
        return body + f"{nl}metadata:{nl}  hosts: {value}"
    block = m.group(1)
    if re.search(r"^[ \t]+hosts:", block, re.M):
        block2 = re.sub(r"^([ \t]+)hosts:.*$", lambda x: f"{x.group(1)}hosts: {value}", block, count=1, flags=re.M)
    else:
        indent = re.match(r"[ \t]+", block).group(0) if block else "  "
        block2 = f"{indent}hosts: {value}{nl}" + block
    return body[:m.start(1)] + block2 + body[m.end(1):]


def main():
    check = "--check" in sys.argv[1:]
    bad = 0
    for path, value in expected().items():
        text = path.read_text(encoding="utf-8")
        m = FM.match(text)
        if not m:
            print(f"ERROR {path.relative_to(ROOT).as_posix()}: no front matter")
            bad += 1
            continue
        if current(m.group(2)) == value:
            continue
        if check:
            print(f"ERROR {path.relative_to(ROOT).as_posix()}: metadata.hosts should be {value}")
            bad += 1
            continue
        new = m.group(1) + rewrite(m.group(2), value) + m.group(3) + text[m.end():]
        path.write_bytes(new.encode("utf-8"))
    print(f"[hosts] {'check' if check else 'write'} done, errors {bad}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
