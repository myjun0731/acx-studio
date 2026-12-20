#!/usr/bin/env python
"""Hook test helper B (act-prd-phase2 design 2.3, TASK-03): static checks over repository files for pyfunc cases.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); no runguard import at all. Relative paths resolve against the repository root.

  failpolicy(path=None)     {"bad": [..], "onFailure": n} for hooks.json (default plugins/runguard/hooks/hooks.json).
                            Only the PreToolUse "Bash|PowerShell" entry may carry an onFailure key; every other command
                            must end with "|| true" (fail-open). n counts the commands that carry onFailure.
  portability(extra=None)   {"hits": [[file, line], ..], "checked": n}: drive-letter paths, POSIX home roots and macOS
                            user roots in scripts/hook_tests/p2_*.jsonl and scripts/hook_tests/data/** (the corpus tsv
                            files and compat_* copies excluded) plus the extra files. The patterns are assembled in
                            code so this file never matches them itself.
  changelog_section(path, anchor, prefixes)
                            {"found", "missing": [..], "dup": [..]}: the level-2 section ("## ") holding a line that
                            contains anchor must exist exactly once; inside it each prefix starts exactly one line.
  idcheck(glob=None)        {"prefixPairs": [[a, b], ..], "fileMismatch": [[file, id], ..]} over case files (default
                            scripts/hook_tests/p2_*.jsonl): an id that is a string prefix of another id (the harness -k
                            selects by prefix), and an id outside its file prefix (p2_<a>_<b>.jsonl -> "p2.<a>.<b>.").
  neutral_fixed(extra=None) {"exit", "findings"} from scripts/check_neutral.py over p2_*.jsonl, scripts/hooktest_*.py,
                            scripts/hook_tests/data/** and the extra files, with the private terms file pointed at a
                            missing path so only the fixed rules (private IP, home path) apply.
Missing targets are not an error: the lists stay empty and checked is 0, so the helper works before later tasks.
"""
import fnmatch
import glob as _glob
import json
import os
import re
import subprocess
import sys
import tempfile

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(REPO, "scripts")
CASES = os.path.join(SCRIPTS, "hook_tests")
DATA = os.path.join(CASES, "data")
HOOKS_JSON = os.path.join(REPO, "plugins", "runguard", "hooks", "hooks.json")
CHECK_NEUTRAL = os.path.join(SCRIPTS, "check_neutral.py")
GATE_EVENT, GATE_MATCHER = "PreToolUse", "Bash|PowerShell"
FAIL_OPEN = "|| true"
PORT_PATTERNS = (
    ("drive", re.compile("[A-Za-z]:" + r"[\\/]")),
    ("home", re.compile(re.escape("/" + "home/"))),
    ("users", re.compile(re.escape("/" + "Users/"))),
)
CORPUS_TSV = ("benign_commands.tsv", "benign_changes_*.tsv")
COMPAT_DIR = "compat_*"
NEUTRAL_TAIL = re.compile(r"^\[neutral\] files=\d+ terms=\d+ findings=(\d+)\s*$", re.M)
NEUTRAL_TIMEOUT = 50
TERMS_ENV = "ACT_PRIVATE_TERMS_FILE"


def _path(p):
    return p if os.path.isabs(p) else os.path.join(REPO, p)


def _shown(p):
    """Repository-relative POSIX path, or the bare file name for a file outside the repository."""
    real = os.path.realpath(p)
    try:
        rel = os.path.relpath(real, os.path.realpath(REPO))
    except ValueError:      # another drive on Windows
        return os.path.basename(real)
    if rel == ".." or rel.startswith(".." + os.sep):
        return os.path.basename(real)
    return rel.replace(os.sep, "/")


def _as_list(v):
    if v is None:
        return []
    return [v] if isinstance(v, str) else list(v)


def _read_text(p):
    """File text (UTF-8, replace) or None for a binary or unreadable file."""
    try:
        with open(p, "rb") as f:
            data = f.read()
    except OSError:
        return None
    if b"\0" in data:
        return None
    return data.decode("utf-8", "replace")


# ---------------------------------------------------------------- failpolicy (AC-030-1)

def failpolicy(path=None):
    """Fail policy of the hook registrations: gate fail-closed via onFailure, everything else fail-open."""
    with open(_path(path) if path else HOOKS_JSON, encoding="utf-8") as f:
        doc = json.load(f)
    bad, on_failure = [], 0
    events = (doc.get("hooks") if isinstance(doc, dict) else None) or {}
    if not isinstance(events, dict) or not events:
        return {"bad": ["no hooks"], "onFailure": 0}
    for event, entries in events.items():
        for i, entry in enumerate(entries if isinstance(entries, list) else []):
            matcher = entry.get("matcher") if isinstance(entry, dict) else None
            hooks = entry.get("hooks") if isinstance(entry, dict) else None
            for j, h in enumerate(hooks if isinstance(hooks, list) else []):
                where = "%s[%d].hooks[%d]" % (event, i, j)
                if not isinstance(h, dict):
                    bad.append("%s: not an object" % where)
                    continue
                cmd = h.get("command")
                if "onFailure" in h:
                    on_failure += 1
                    if event != GATE_EVENT or matcher != GATE_MATCHER:
                        bad.append("%s: onFailure outside %s %s" % (where, GATE_EVENT, GATE_MATCHER))
                elif not isinstance(cmd, str) or not cmd.rstrip().endswith(FAIL_OPEN):
                    bad.append("%s: command does not end with '%s'" % (where, FAIL_OPEN))
    return {"bad": bad, "onFailure": on_failure}


# ---------------------------------------------------------------- portability (AC-034-2)

def _data_files(skip_corpus):
    out = []
    if not os.path.isdir(DATA):
        return out
    for dp, dns, fns in os.walk(DATA):
        dns[:] = sorted(d for d in dns if not (skip_corpus and fnmatch.fnmatch(d, COMPAT_DIR)))
        for fn in sorted(fns):
            if skip_corpus and any(fnmatch.fnmatch(fn, pat) for pat in CORPUS_TSV):
                continue
            out.append(os.path.join(dp, fn))
    return out


def _case_files():
    return sorted(_glob.glob(os.path.join(CASES, "p2_*.jsonl")))


def portability(extra=None):
    """Lines holding a drive-letter path or a home root in the new case files and data files (plus extra)."""
    files = _case_files() + _data_files(True) + [_path(p) for p in _as_list(extra)]
    hits, checked = [], 0
    for p in files:
        text = _read_text(p)
        if text is None:
            continue
        checked += 1
        for n, line in enumerate(text.splitlines(), 1):
            if any(rx.search(line) for _, rx in PORT_PATTERNS):
                hits.append([_shown(p), n])
    return {"hits": hits, "checked": checked}


# ---------------------------------------------------------------- changelog_section (AC-036-5)

def changelog_section(path, anchor, prefixes):
    """The single level-2 section that holds anchor carries each prefix on exactly one line."""
    prefixes = _as_list(prefixes)
    text = _read_text(_path(path)) or ""
    sections, cur = [], None
    for line in text.splitlines():
        if line.startswith("## "):
            cur = [line]
            sections.append(cur)
        elif cur is not None:
            cur.append(line)
    holding = [s for s in sections if any(anchor in line for line in s)]
    if len(holding) != 1:
        return {"found": False, "missing": list(prefixes), "dup": []}
    body = [line.strip() for line in holding[0][1:]]
    missing, dup = [], []
    for pre in prefixes:
        n = sum(1 for line in body if line.startswith(pre))
        if n == 0:
            missing.append(pre)
        elif n > 1:
            dup.append(pre)
    return {"found": True, "missing": missing, "dup": dup}


# ---------------------------------------------------------------- idcheck (D-23, AC-037-2)

def _file_prefix(p):
    stem = os.path.splitext(os.path.basename(p))[0]
    return stem.replace("_", ".") + "."


def _ids(p):
    out = []
    text = _read_text(p) or ""
    for line in text.splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        try:
            c = json.loads(s)
        except ValueError:
            continue
        if isinstance(c, dict) and isinstance(c.get("id"), str):
            out.append(c["id"])
    return out


def idcheck(glob=None):
    """Case id rules: no id is a string prefix of another, and each id starts with its file prefix."""
    pats = _as_list(glob) or [os.path.join(CASES, "p2_*.jsonl")]
    files = sorted({f for pat in pats for f in _glob.glob(_path(pat))})
    mismatch, all_ids = [], set()
    for f in files:
        pre = _file_prefix(f)
        for cid in _ids(f):
            all_ids.add(cid)
            if not cid.startswith(pre):
                mismatch.append([os.path.basename(f), cid])
    ordered = sorted(all_ids)
    pairs = []
    for i, a in enumerate(ordered):
        for b in ordered[i + 1:]:
            if not b.startswith(a):
                break
            pairs.append([a, b])
    return {"prefixPairs": pairs, "fileMismatch": mismatch}


# ---------------------------------------------------------------- neutral_fixed (AC-033-1, in-repo part)

def neutral_fixed(extra=None):
    """check_neutral.py fixed rules (no private terms) over the phase 2 test assets and the extra files."""
    files = _case_files() + sorted(_glob.glob(os.path.join(SCRIPTS, "hooktest_*.py"))) + _data_files(False)
    files += [_path(p) for p in _as_list(extra)]
    # Relative to REPO (the cwd below): absolute paths of ~350 files exceed the Windows command line limit (32,767).
    files = [os.path.relpath(f, REPO) if os.path.splitdrive(f)[0] == os.path.splitdrive(REPO)[0] else f
             for f in files]
    env = dict(os.environ)
    env[TERMS_ENV] = os.path.join(tempfile.gettempdir(), "hooktest-static-no-terms", "absent.txt")
    env["PYTHONIOENCODING"] = "utf-8"
    try:
        p = subprocess.run([sys.executable, CHECK_NEUTRAL] + files, cwd=REPO, env=env, capture_output=True,
                           timeout=NEUTRAL_TIMEOUT)
    except subprocess.TimeoutExpired:
        return {"exit": -1, "findings": -1}
    out = p.stdout.decode("utf-8", "replace")
    m = NEUTRAL_TAIL.findall(out)
    return {"exit": p.returncode, "findings": int(m[-1]) if m else -1}
