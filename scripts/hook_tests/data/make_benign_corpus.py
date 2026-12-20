#!/usr/bin/env python
"""Benign command corpus generator (act-prd-phase2 design 2.4(c)(f), TASK-07).

Source: plugins/*/commands/*.md and plugins/**/SKILL.md, read from the file system in sorted order (the same result
with or without git). Only the "# source-commit" header line asks git, and says "unknown" without it.

Extraction (the single source of the rules; scripts/hooktest_corpus.py imports extract_rows from here):
  - fenced blocks whose language is bash|sh|shell (shell "bash") or powershell|pwsh|ps1 (shell "pwsh")
  - blank lines and lines starting with "#" are dropped
  - a line ending in "\\" (bash) or "`" / "^" (pwsh) joins the next line with one space
  - the buffer is flushed at the end of a block (or at the end of the file for an unclosed block)
  - commands holding a tab or an RFC 1918 IPv4 address are skipped (neutrality: no private IPs in data/); (shell, command) pairs are de-duplicated and sorted

Output benign_commands.tsv (UTF-8, LF): three header lines, then <shell>\\t<decision|none>\\t<rule|none>\\t<command>
with the verdict of the gate at generation time (rg_gate.evaluate, fixed root/home, empty config).

  make_benign_corpus.py --refresh   rewrite the baseline; existing benign_changes_*.tsv files keep their header only
  make_benign_corpus.py --check     print how many (shell, command) rows differ from a fresh extraction; exit 1 if any
Zero dependencies (Python stdlib); rg_gate is loaded at call time through importlib.
"""
import argparse
import glob
import importlib
import os
import re
import subprocess
import sys

DATA_DIR = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(os.path.dirname(DATA_DIR)))
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
BASELINE = os.path.join(DATA_DIR, "benign_commands.tsv")
CHANGES_PREFIX = "benign_changes_"
GENERATOR = "make_benign_corpus.py"
JUDGE_ROOT = "/w/proj"
JUDGE_HOME = "/hm/u"
SOURCE_GLOBS = (("plugins", "*", "commands", "*.md"), ("plugins", "**", "SKILL.md"))
PRIVATE_IP_RE = re.compile(r"\b(10\.\d+|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+\b")
FENCE_RE = re.compile(r"^\s*```+\s*([A-Za-z0-9_+-]*)")
LANG = {"bash": "bash", "sh": "bash", "shell": "bash", "powershell": "pwsh", "pwsh": "pwsh", "ps1": "pwsh"}
CONT = {"bash": ("\\",), "pwsh": ("`", "^")}


def source_files(root):
    """Sorted (by repo-relative POSIX path) list of absolute source paths under root."""
    found = {}
    for parts in SOURCE_GLOBS:
        for p in glob.glob(os.path.join(root, *parts), recursive=True):
            if os.path.isfile(p):
                found[os.path.relpath(p, root).replace(os.sep, "/")] = p
    return [found[k] for k in sorted(found)]


def extract_file(text):
    """Logical command lines [(shell, command), ..] of one markdown text, in order (duplicates kept)."""
    out = []
    lang, buf, inside = None, "", False

    def flush():
        cmd = buf.strip()
        if lang and cmd:
            out.append((lang, cmd))

    for line in text.splitlines():
        m = FENCE_RE.match(line)
        if m:
            if not inside:
                inside, lang, buf = True, LANG.get(m.group(1).lower()), ""
            else:
                flush()
                inside, lang, buf = False, None, ""
            continue
        if not inside or not lang:
            continue
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        cont = s.endswith(CONT[lang])
        piece = s[:-1].rstrip() if cont else s
        buf = (buf + " " + piece).strip() if buf else piece
        if not cont:
            flush()
            buf = ""
    if inside:
        flush()
    return out


def extract(root):
    """(source file count, logical line count, sorted unique [(shell, command), ..]) for a repository root."""
    files = source_files(root)
    rows, logical = set(), 0
    for f in files:
        with open(f, encoding="utf-8", errors="replace") as fh:
            lines = extract_file(fh.read())
        logical += len(lines)
        rows.update(r for r in lines if "\t" not in r[1] and not PRIVATE_IP_RE.search(r[1]))
    return len(files), logical, sorted(rows)


def extract_rows(root):
    return extract(root)[2]


def _gate():
    if HOOKS_DIR not in sys.path:
        sys.path.append(HOOKS_DIR)
    return importlib.import_module("rg_gate")


def judge(gate, shell, command):
    """(decision, rule) of the current gate; None stays None."""
    d = gate.evaluate(command, shell, JUDGE_ROOT, JUDGE_HOME, {})
    return d.get("decision"), d.get("rule")


def source_commit(root):
    try:
        p = subprocess.run(["git", "-C", root, "rev-parse", "HEAD"], capture_output=True, text=True, timeout=30)
        sha = p.stdout.strip()
        if p.returncode == 0 and re.fullmatch(r"[0-9a-f]{40,64}", sha):
            return sha
    except (OSError, subprocess.SubprocessError):
        pass
    return "unknown"


def read_baseline_pairs(path):
    """Set of (shell, command) body rows of a baseline file, or None when it cannot be read."""
    try:
        with open(path, encoding="utf-8", newline="") as fh:
            text = fh.read()
    except OSError:
        return None
    pairs = set()
    for line in text.split("\n"):
        if not line or line.startswith("#"):
            continue
        cols = line.split("\t")
        if len(cols) == 4:
            pairs.add((cols[0], cols[3]))
    return pairs


def render(root):
    _, _, rows = extract(root)
    gate = _gate()
    body = []
    for shell, cmd in rows:
        d, r = judge(gate, shell, cmd)
        body.append("\t".join((shell, d or "none", r or "none", cmd)))
    head = ["# source-commit: " + source_commit(root), "# generator: " + GENERATOR, "# lines: %d" % len(body)]
    return "\n".join(head + body) + "\n", len(body)


def refresh(root=REPO, out=BASELINE):
    text, n = render(root)
    with open(out, "w", encoding="utf-8", newline="") as fh:
        fh.write(text)
    reset = []
    for name in sorted(os.listdir(os.path.dirname(out))):
        if name.startswith(CHANGES_PREFIX) and name.endswith(".tsv"):
            feature = name[len(CHANGES_PREFIX):-len(".tsv")]
            with open(os.path.join(os.path.dirname(out), name), "w", encoding="utf-8", newline="") as fh:
                fh.write("# feature: %s\n" % feature)
            reset.append(name)
    print("corpus refresh: %d rows -> %s%s" % (n, os.path.basename(out),
                                              ("; header only: " + ", ".join(reset)) if reset else ""))
    return 0


def check(root=REPO, path=BASELINE):
    stored = read_baseline_pairs(path)
    if stored is None:
        print("corpus check: %s missing" % os.path.basename(path))
        return 1
    fresh = set(extract_rows(root))
    added, removed = len(fresh - stored), len(stored - fresh)
    print("corpus check: %d rows differ (added %d, removed %d; baseline %d, fresh %d)"
          % (added + removed, added, removed, len(stored), len(fresh)))
    return 1 if added + removed else 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--refresh", action="store_true", help="rewrite benign_commands.tsv from the current sources")
    g.add_argument("--check", action="store_true", help="compare a fresh extraction with benign_commands.tsv")
    a = ap.parse_args(argv)
    return refresh() if a.refresh else check()


if __name__ == "__main__":
    sys.exit(main())
