"""Leaf id sets of the runguard Phase 2c case files, checked inside the repository (stdlib only).

scripts/hook_tests/data/ids_2c.jsonl holds one line per Phase 2c case file:
    {"file": "<name>.jsonl", "prefix": "<file prefix>", "mode": "exact"|"min", "ids": [leaf ids]}
The case files live in the parent directory of the data directory (scripts/hook_tests/).

check(path=None, require_all=False)
    For every line whose case file exists: the set of case ids in that file must equal the listed ids (mode "exact")
    or contain them (mode "min"). A case file that does not exist yet is skipped and reported under "absent", unless
    require_all is true, in which case it is a mismatch. Returns {"mismatch": [[file, kind, ids]], "checked": [files],
    "absent": [files]}; kind is "missing" (listed, not in the file), "extra" (in the file, not listed; exact mode
    only), "absent" (file missing under require_all) or "badline" (unreadable line).
prefixmap(path=None)
    Every line's prefix is the file name rule (p2_a_b.jsonl -> "p2.a.b."), every listed id starts with it, the mode is
    "exact" or "min", ids are unique, and each file appears once. Returns {"bad": [...], "lines": n}.

Command line: python scripts/hooktest_ids.py [--require-all] [IDS_FILE]
    prints {"check": ..., "prefixmap": ...} as JSON; exit 0 when both are clean, 1 otherwise.
"""
import json
import os
import sys

SCRIPTS = os.path.dirname(os.path.abspath(__file__))
DEFAULT = os.path.join(SCRIPTS, "hook_tests", "data", "ids_2c.jsonl")
MODES = ("exact", "min")


def _path(path):
    return os.path.abspath(path) if path else DEFAULT


def _lines(path):
    """[(line number, dict or None)] of the non-empty lines."""
    out = []
    with open(path, encoding="utf-8") as f:
        for n, raw in enumerate(f, 1):
            s = raw.strip()
            if not s:
                continue
            try:
                d = json.loads(s)
            except ValueError:
                d = None
            out.append((n, d if isinstance(d, dict) else None))
    return out


def _file_prefix(name):
    stem = os.path.splitext(os.path.basename(name))[0]
    return stem.replace("_", ".") + "."


def _case_ids(path):
    ids = []
    with open(path, encoding="utf-8") as f:
        for raw in f:
            s = raw.strip()
            if not s or s.startswith("#"):
                continue
            try:
                c = json.loads(s)
            except ValueError:
                continue
            if isinstance(c, dict) and isinstance(c.get("id"), str):
                ids.append(c["id"])
    return ids


def check(path=None, require_all=False):
    path = _path(path)
    cases_dir = os.path.dirname(os.path.dirname(path))
    mismatch, checked, absent = [], [], []
    for n, d in _lines(path):
        if d is None or not isinstance(d.get("file"), str) or not isinstance(d.get("ids"), list):
            mismatch.append(["line %d" % n, "badline", []])
            continue
        name = os.path.basename(d["file"])
        f = os.path.join(cases_dir, name)
        if not os.path.isfile(f):
            absent.append(name)
            if require_all:
                mismatch.append([name, "absent", []])
            continue
        checked.append(name)
        want, got = set(d["ids"]), set(_case_ids(f))
        miss = sorted(want - got)
        if miss:
            mismatch.append([name, "missing", miss])
        extra = sorted(got - want)
        if extra and d.get("mode") != "min":
            mismatch.append([name, "extra", extra])
    return {"mismatch": mismatch, "checked": checked, "absent": absent}


def prefixmap(path=None):
    path = _path(path)
    bad, seen, n_lines = [], set(), 0
    for n, d in _lines(path):
        n_lines += 1
        if d is None or not isinstance(d.get("file"), str):
            bad.append("line %d: unreadable" % n)
            continue
        name = os.path.basename(d["file"])
        pre = _file_prefix(name)
        if name in seen:
            bad.append("%s: listed twice" % name)
        seen.add(name)
        if d.get("prefix") != pre:
            bad.append("%s: prefix %r != %r" % (name, d.get("prefix"), pre))
        if d.get("mode") not in MODES:
            bad.append("%s: mode %r" % (name, d.get("mode")))
        ids = d.get("ids") if isinstance(d.get("ids"), list) else []
        if not ids:
            bad.append("%s: no ids" % name)
        if len(set(ids)) != len(ids):
            bad.append("%s: duplicate ids" % name)
        off = [i for i in ids if not (isinstance(i, str) and i.startswith(pre) and len(i) > len(pre))]
        if off:
            bad.append("%s: ids outside the prefix %s" % (name, off[:5]))
    return {"bad": bad, "lines": n_lines}


def main(argv=None):
    args = list(sys.argv[1:] if argv is None else argv)
    require_all = "--require-all" in args
    rest = [a for a in args if a != "--require-all"]
    if len(rest) > 1 or any(a.startswith("-") for a in rest):
        sys.stderr.write("usage: hooktest_ids.py [--require-all] [IDS_FILE]\n")
        return 2
    path = rest[0] if rest else None
    res = {"check": check(path, require_all), "prefixmap": prefixmap(path)}
    sys.stdout.write(json.dumps(res, sort_keys=True) + "\n")
    return 0 if not res["check"]["mismatch"] and not res["prefixmap"]["bad"] else 1


if __name__ == "__main__":
    sys.exit(main())
