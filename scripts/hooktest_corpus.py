#!/usr/bin/env python
"""Hook test helper (act-prd-phase2 design 2.3 and 2.4(c)-(e), TASK-07): benign corpus comparison for pyfunc cases.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); rg_gate and the corpus generator (scripts/hook_tests/data/make_benign_corpus.py,
the single source of the extraction rules) are loaded at call time through importlib.

  corpus_delta(tsv=None, changes_glob=None)
        {"unexpected", "stale", "malformed", "rows", "rankUp"}: every baseline row of benign_commands.tsv is judged
        again with rg_gate.evaluate and compared with the stored verdict.
          unexpected  [shell, command, "stored", "current"] whose verdict changed without a matching row
                      (shell, command, new verdict) in a change file; every rank drop lands here
          stale       [file, shell, command, reason] change rows whose command is not in the baseline or whose new
                      verdict is not the current one
          malformed   "<file>:<line>: <reason>" header, column or reason problems in the baseline and change files
          rows        baseline body rows; rankUp  rows whose rank went up (deny 2 > ask 1 > None 0)
        Lists hold at most 50 entries. Change files default to data/benign_changes_*.tsv.
  inline_negatives(path=None)  {"bad": [[command, decision, rule], ..], "rows": n} for data/benign_inline.txt
  extract_rows(root)           {"rows": [[shell, command], ..]} with the generator's extraction rules
Relative paths resolve against the repository root.
"""
import glob
import importlib.util
import os
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
DATA_DIR = os.path.join(REPO, "scripts", "hook_tests", "data")
GENERATOR_PATH = os.path.join(DATA_DIR, "make_benign_corpus.py")
BASELINE = os.path.join(DATA_DIR, "benign_commands.tsv")
CHANGES_GLOB = os.path.join(DATA_DIR, "benign_changes_*.tsv")
INLINE = os.path.join(DATA_DIR, "benign_inline.txt")
SHELLS = ("bash", "pwsh")
DECISIONS = ("none", "ask", "deny")
RANK = {"deny": 2, "ask": 1, None: 0}
REASON_PREFIX = "reason: "
LIST_CAP = 50


def _generator():
    spec = importlib.util.spec_from_file_location("make_benign_corpus", GENERATOR_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _gate():
    if HOOKS_DIR not in sys.path:
        sys.path.append(HOOKS_DIR)
    return importlib.import_module("rg_gate")


def _path(p, default):
    if p is None:
        return default
    return p if os.path.isabs(p) else os.path.join(REPO, p)


def _read_lines(path):
    with open(path, encoding="utf-8", newline="") as fh:
        text = fh.read()
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    return lines


def _verdict(d, r):
    return None if d == "none" else d, None if r == "none" else r


def _fmt(v):
    return "%s/%s" % (v[0] or "none", v[1] or "none")


def _valid_verdict(d, r):
    return d in DECISIONS and bool(r) and (d == "none") == (r == "none")


def _parse_baseline(path, malformed):
    name = os.path.basename(path)
    try:
        lines = _read_lines(path)
    except OSError:
        malformed.append("%s: missing" % name)
        return []
    heads = ("# source-commit: ", "# generator: ", "# lines: ")
    declared = None
    for i, prefix in enumerate(heads):
        if i >= len(lines) or not lines[i].startswith(prefix) or not lines[i][len(prefix):].strip():
            malformed.append("%s:%d: header %r missing" % (name, i + 1, prefix.strip()))
        elif i == 2:
            v = lines[i][len(prefix):].strip()
            declared = int(v) if v.isdigit() else None
            if declared is None:
                malformed.append("%s:3: '# lines' is not a number" % name)
    rows = []
    for no, line in enumerate(lines[3:], 4):
        if line.startswith("#"):
            malformed.append("%s:%d: unknown '#' line" % (name, no))
            continue
        cols = line.split("\t")
        if len(cols) != 4 or cols[0] not in SHELLS or not _valid_verdict(cols[1], cols[2]) or not cols[3]:
            malformed.append("%s:%d: not <shell>\\t<decision>\\t<rule>\\t<command>" % (name, no))
            continue
        rows.append((cols[0], cols[3], _verdict(cols[1], cols[2])))
    if declared is not None and declared != len(lines) - 3:
        malformed.append("%s:3: '# lines: %d' but %d body rows" % (name, declared, len(lines) - 3))
    return rows


def _parse_changes(paths, malformed):
    changes, where = {}, {}
    for path in paths:
        name = os.path.basename(path)
        try:
            lines = _read_lines(path)
        except OSError:
            malformed.append("%s: unreadable" % name)
            continue
        if not lines or not lines[0].startswith("# feature: ") or not lines[0][len("# feature: "):].strip():
            malformed.append("%s:1: header '# feature: <name>' missing" % name)
        for no, line in enumerate(lines[1:], 2):
            if line.startswith("#"):
                malformed.append("%s:%d: unknown '#' line" % (name, no))
                continue
            cols = line.split("\t")
            if len(cols) != 5 or cols[0] not in SHELLS or not _valid_verdict(cols[1], cols[2]) or not cols[3]:
                malformed.append("%s:%d: not <shell>\\t<decision>\\t<rule>\\t<command>\\treason: .." % (name, no))
                continue
            if not cols[4].startswith(REASON_PREFIX) or not cols[4][len(REASON_PREFIX):].strip():
                malformed.append("%s:%d: empty reason" % (name, no))
                continue
            key = (cols[0], cols[3])
            if key in changes:
                malformed.append("%s:%d: same command already in %s" % (name, no, where[key]))
                continue
            changes[key], where[key] = _verdict(cols[1], cols[2]), name
    return changes, where


def corpus_delta(tsv=None, changes_glob=None):
    malformed = []
    rows = _parse_baseline(_path(tsv, BASELINE), malformed)
    paths = sorted(glob.glob(_path(changes_glob, CHANGES_GLOB)))
    changes, where = _parse_changes(paths, malformed)
    gen, gate = _generator(), _gate()
    unexpected, stale, rank_up, seen = [], [], 0, set()
    for shell, cmd, stored in rows:
        seen.add((shell, cmd))
        current = gen.judge(gate, shell, cmd)
        new = changes.get((shell, cmd))
        if new is not None and new != current:
            stale.append([where[(shell, cmd)], shell, cmd, "new %s, current %s" % (_fmt(new), _fmt(current))])
        if current == stored:
            continue
        up = RANK.get(current[0], 0) > RANK.get(stored[0], 0)
        rank_up += up
        if RANK.get(current[0], 0) < RANK.get(stored[0], 0) or new != current:
            unexpected.append([shell, cmd, _fmt(stored), _fmt(current)])
    for key in sorted(set(changes) - seen):
        stale.append([where[key], key[0], key[1], "not in the baseline"])
    return {"unexpected": unexpected[:LIST_CAP], "stale": stale[:LIST_CAP], "malformed": malformed[:LIST_CAP],
            "rows": len(rows), "rankUp": rank_up}


def inline_negatives(path=None):
    gen, gate = _generator(), _gate()
    bad, n = [], 0
    for line in _read_lines(_path(path, INLINE)):
        cmd = line.strip()
        if not cmd or cmd.startswith("#"):
            continue
        n += 1
        d, r = gen.judge(gate, "bash", cmd)
        if d is not None or r is not None:
            bad.append([cmd, d, r])
    return {"bad": bad[:LIST_CAP], "rows": n}


def extract_rows(root):
    return {"rows": [[shell, cmd] for shell, cmd in _generator().extract_rows(_path(root, REPO))]}
