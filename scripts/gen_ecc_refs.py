#!/usr/bin/env python
"""Generator for the ECC reference token list (scripts/ecc_refs.json).

check_skills.py needs ECC's name list to catch ECC-only references (skills, agents, commands) in SKILL.md bodies.
So that linting does not require an ECC checkout every time, only the names are extracted from a pinned commit and kept in the repo.
Regenerate it from a new commit at the quarterly upstream re-check.

Usage
  python scripts/gen_ecc_refs.py <path to ECC checkout> [--allow-dirty]

Refused when the checkout has uncommitted changes or untracked files, because the recorded sha and the name list would disagree.

Files in the ECC checkout are only read (no scripts run). Only directory and file names are used; file bodies are not read.
"""
import json, subprocess, sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "scripts" / "ecc_refs.json"


def _git(repo, *args):
    """stdout of a git command in repo, decoded as UTF-8 (invalid bytes replaced). Exits on failure."""
    p = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, encoding="utf-8",
                       errors="replace")
    if p.returncode != 0:
        sys.exit(f"git {' '.join(args)} 실패: {(p.stderr or '').strip()}")
    return p.stdout or ""


def main():
    args = [a for a in sys.argv[1:] if a != "--allow-dirty"]
    allow_dirty = len(args) != len(sys.argv) - 1
    if len(args) != 1:
        sys.exit(__doc__)
    ecc = Path(args[0]).resolve()
    if not (ecc / "skills").is_dir() or not (ecc / "agents").is_dir():
        sys.exit(f"ECC 체크아웃이 아님: {ecc}")
    sha = _git(ecc, "rev-parse", "HEAD").strip()
    # -z: raw path names (no quoting, any core.quotepath), decoded as UTF-8 whatever the locale (cp949 on Korean Windows)
    entries = [e for e in _git(ecc, "status", "--porcelain", "-z", "--", "skills", "agents", "commands").split("\0") if e]
    dirty = "\n".join(entries)
    if dirty and not allow_dirty:
        sys.exit(f"ECC 체크아웃에 커밋하지 않은 변경이 있음(sha {sha[:7]}와 목록이 어긋남):\n{dirty}\n--allow-dirty 로 무시 가능")
    data = {
        "source": "https://github.com/affaan-m/ECC",
        "sha": sha,
        "skills": sorted(p.parent.name for p in (ecc / "skills").glob("*/SKILL.md")),
        "agents": sorted(p.stem for p in (ecc / "agents").glob("*.md")),
        "commands": sorted(p.stem for p in (ecc / "commands").glob("*.md")),
    }
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"{OUT.relative_to(ROOT)}: sha {sha[:7]}, skills {len(data['skills'])}, agents {len(data['agents'])}, commands {len(data['commands'])}")


if __name__ == "__main__":
    main()
