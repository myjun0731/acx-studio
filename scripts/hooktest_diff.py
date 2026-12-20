#!/usr/bin/env python
"""Hook test helper (act-prd-phase2c design D-2c-09, 2.3(n), TASK-05): differential equivalence against 0.3.0.

The 0.3.0 hooks live as byte copies in scripts/hook_tests/data/compat_0_3_0 (TASK-01, SOURCE.txt). They run in a
child interpreter whose sys.path starts with the snapshot hooks directory (python -I -B, so neither the current hooks
nor bytecode files get in the way); the current modules are imported in this process, so a pyfunc `patch` on
rg_gate.* / rg_shparse.* reaches the side under test only. Every function returns a JSON-serialisable dict, so a
pyfunc case judges it with expect.returns (partial match). Zero dependencies (Python stdlib).

Inputs ("which")
  corpus  (command, shell, root, home, cfg_gate) of every pyfunc rg_gate.evaluate case in gate.jsonl and the 2a/2b
          p2_*.jsonl files (the 2c files named in data/ids_2c.jsonl are new behaviour, not a baseline), plus
          (command, shell, depth) of the rg_shparse.parse cases; cases with patch, setup, caps, expectFail or a <TOKEN>
          argument are left out
  benign  the rows of data/benign_commands.tsv (shell column bash|pwsh)
  fuzz    hooktest_fuzzcrash.fuzz_input(seed) for seeds 0..FUZZ_SEEDS-1, once as bash and once as pwsh
  cwd     CWD_COMMANDS: relative-path deletes whose meaning depends on the session directory (BC-2)

parse_equiv(which)
        {"mismatch": [..<=50], "count", "checked"}: rg_shparse.parse output, JSON text byte for byte, equals the 0.3.0
        copy's. which is corpus | benign | fuzz.
          mismatch  [shell, command, depth]
parse_strip(which="all")
        {"mismatch": [..<=50], "count", "checked"}: parse(c) == parse_ex(c) without the "redirects" keys (top level
        and every segment), and parse_ex adds exactly those keys. which is corpus | benign | fuzz | redir | all.
gate_equiv(which, cwd_mode="all")
        {"mismatch": [..<=50], "count", "allowed": {name: [..<=50]}, "allowedCount": {name: n}, "checked"}:
        rg_gate.evaluate of the current code and of the 0.3.0 copy, per cwd mode. The mode's directory is passed as cfg_gate["cwd"] to both sides
        (0.3.0 does not read the key); "none" passes no key. A difference is "allowed" under the first ALLOWED_DIFF
        predicate that accepts it, otherwise it is a mismatch.
          cwd modes  root = <root>, sub = <root>/src, wt = <root>/.claude/worktrees/agent-x, out = <parent>/other;
                     "all" = the four of them
          mismatch   [mode, shell, command, "<0.3.0 decision>/<rule>", "<current decision>/<rule>"]
          allowedCount  the full number of differences each predicate accepted (the lists stop at LIST_CAP)
snapshot_sha()
        {"bad": [..], "files": n}: every "<sha1>  <path>" line of compat_0_3_0/SOURCE.txt matches the copied file.

ALLOWED_DIFF {name: predicate(case, old, new, oracle) -> bool}
        case    {"command", "shell", "root", "home", "cfg", "mode", "cwd"} (cfg includes the injected cwd)
        old/new {"decision", "rule"} of 0.3.0 / current
        oracle  oracle([(command, shell, root, home, cfg), ...]) -> [{"decision", "rule"}, ...] from the 0.3.0 copy,
                for the "absolute path re-query" of 2.3(n)
        TASK-05 ships both names with predicates that accept nothing; TASK-09 fills the bodies.
        g10 (2d TASK-03): the only difference is the new gate rule G10 (Playwright snapshot baseline update).
INJECT_RULE {rule: rule}
        renames rules of the current side before the comparison. Empty in normal runs; the sensitivity case
        p2.diff.selfcheck.allowed patches it (e.g. {"G1o": "G1p"}) to show ALLOWED_DIFF does not absorb a rule
        difference it has no predicate for.
"""
import hashlib
import importlib
import json
import os
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
SCRIPTS_DIR = os.path.join(REPO, "scripts")
CASES_DIR = os.path.join(REPO, "scripts", "hook_tests")
DATA_DIR = os.path.join(CASES_DIR, "data")
SNAPSHOT = os.path.join(DATA_DIR, "compat_0_3_0")
SNAPSHOT_HOOKS = os.path.join(SNAPSHOT, "plugins", "runguard", "hooks")
IDS_2C = os.path.join(DATA_DIR, "ids_2c.jsonl")
BENIGN = os.path.join(DATA_DIR, "benign_commands.tsv")
LIST_CAP = 50
FUZZ_SEEDS = 2000
ROOT, HOME = "/w/proj", "/hm/u"
CFG = {"maxUnwrapDepth": 2, "allowPaths": ["/tmp"], "ruleActions": {}}
CWD_MODES = ("root", "sub", "wt", "out")
CHILD_TIMEOUT = 150
_TOKEN_MARKS = ("<ROOT>", "<TMP>", "<REPO>", "<HOME>")

# Relative targets whose real path depends on the session directory (design BC-2, 2.4(a)). Nothing here is
# expected to differ before TASK-09; afterwards the differences must land in ALLOWED_DIFF.
CWD_COMMANDS = (
    ("bash", "rm -rf ."), ("bash", "rm -rf .."), ("bash", "rm -rf ../.."), ("bash", "rm -rf ../../.."),
    ("bash", "rm -rf ../../../.."), ("bash", "rm -rf ./build"), ("bash", "rm -rf build"), ("bash", "rm -rf *"),
    ("bash", "rm -rf ./*"), ("bash", "rm -rf ../lib"), ("bash", "rm -rf ../agent-y"), ("bash", "rm -rf ../../.act"),
    ("bash", "rm -rf .claude"), ("bash", "rm -rf .act"), ("bash", "rm -rf src"), ("bash", "rm -f a.txt"),
    ("bash", "cd .. && rm -rf build"), ("bash", "cd /w/proj && rm -rf ."), ("bash", "rm -r -- ../x"),
    ("bash", "find .. -delete"), ("bash", "git clean -fdx"), ("bash", "rmdir ../empty"),
    ("pwsh", "Remove-Item -Recurse -Force ."), ("pwsh", "Remove-Item -Recurse -Force .."),
    ("pwsh", "Remove-Item -Recurse -Force ..\\.."), ("pwsh", "Remove-Item -Recurse -Force .\\build"),
    ("pwsh", "rm -r -fo ../lib"), ("bash", "cmd /c rd /s /q .."), ("bash", "cmd /c rd /s /q build"),
)


def _never(*_):
    return False


# 2.3(n): TASK-09 replaces these bodies (prot: G1p on a protected target the 0.3.0 copy would allow when asked about
# the real path; cwdfix: G1o/G1 -> None in sub/wt for in-root, unprotected, unguarded real targets).
def pred_prot(case, old, new, oracle, want="prot"):
    """2.3(n) prot: the current G1p ask names a protected target, and the 0.3.0 copy asked about the real targets
    (absolute path re-query) allows the command, so G1p only strengthens it.

    Shared with pred_cwdfix (want="cwdfix"): the current code is re-run with rg_gate.classify, _protected_class and
    _cwd_guard wrapped to record every resolved delete target's class and the two R5 facts. The re-query runs the
    0.3.0 copy in a child interpreter whose top-level rg_gate._rules starts in the session directory the current
    code uses (rg_gate._cwd_base), so relative targets resolve to the same absolute paths as on the current side; a
    textual "cd <cwd> &&" prefix is not used because 0.3.0 keeps both directories after a cd in a command with
    ambiguous control flow. When the current code ignores the cwd (root, outside root, none) the re-query is the
    original command, whose 0.3.0 result is old. The oracle argument stays for the ALLOWED_DIFF interface."""
    if want == "prot":
        if new.get("rule") != "G1p" or new.get("decision") != "ask":
            return False
    elif case.get("mode") not in ("sub", "wt"):
        return False
    gate = _mod("rg_gate")
    seen = {"cls": [], "prot": False, "guard": False}
    orig = (gate.classify, gate._protected_class, gate._cwd_guard)

    def classify(*a):
        c = orig[0](*a)
        seen["cls"].append(c)
        return c

    def protected(*a):
        v = orig[1](*a)
        seen["prot"] = seen["prot"] or bool(v)
        return v

    def guard(*a):
        v = orig[2](*a)
        seen["guard"] = seen["guard"] or bool(v)
        return v

    cfg = json.loads(json.dumps(case.get("cfg") or {}))
    gate.classify, gate._protected_class, gate._cwd_guard = classify, protected, guard
    try:
        cur = gate.evaluate(case["command"], case["shell"], case["root"], case["home"], cfg)
        base = gate._cwd_base(cfg.get("cwd"), case["root"])
    finally:
        gate.classify, gate._protected_class, gate._cwd_guard = orig
    if INJECT_RULE.get(cur.get("rule"), cur.get("rule")) != new.get("rule"):
        return False
    if want == "prot":
        if not seen["prot"]:
            return False
    elif base is None or seen["prot"] or seen["guard"]:
        return False
    elif cur.get("decision") is None and (not seen["cls"] or any(c != "C3" for c in seen["cls"])):
        return False
    if base is None:
        real = old  # the cwd is ignored: the real targets are the root-relative ones 0.3.0 already judged
    else:
        child = (
            "import json, sys\n"
            "spec = json.loads(sys.stdin.buffer.read().decode('utf-8'))\n"
            "sys.path.insert(0, spec['hooks'])\n"
            "import rg_gate\n"
            "top = rg_gate._rules\n"
            "def start(command, kind, ctx, depth, budget, bases):\n"
            "    if budget is None and bases is None:\n"
            "        bases = [spec['base']]\n"
            "    return top(command, kind, ctx, depth, budget, bases)\n"
            "rg_gate._rules = start\n"
            "r = rg_gate.evaluate(*spec['item'])\n"
            "sys.stdout.write(json.dumps({'decision': r.get('decision'), 'rule': r.get('rule')}))\n"
        )
        spec = {"hooks": SNAPSHOT_HOOKS, "base": base,
                "item": [case["command"], case["shell"], case["root"], case["home"], case.get("cfg") or {}]}
        try:
            p = subprocess.run([sys.executable, "-I", "-B", "-c", child], input=json.dumps(spec).encode("utf-8"),
                               capture_output=True, timeout=CHILD_TIMEOUT, cwd=SNAPSHOT_HOOKS)
            real = json.loads(p.stdout.decode("utf-8")) if p.returncode == 0 else None
        except (OSError, ValueError, subprocess.SubprocessError):
            real = None
        if not isinstance(real, dict):
            return False
    if want == "prot":
        return real.get("decision") is None
    return real.get("decision") == cur.get("decision") and real.get("rule") == cur.get("rule")


def pred_cwdfix(case, old, new, oracle):
    """2.3(n) cwdfix, only in cwd modes sub and wt where the current code uses the cwd: no resolved target is
    protected or guarded (D-2c-19), and the current result equals the 0.3.0 re-query on the real targets (decision
    and rule). For the table's case (G1o/G1, or the PowerShell/cmd G2o/G2, -> None) every resolved target must also
    be inside root (C3). The equality form also admits a 0.3.0 misreading of a relative path as a system path (for
    example "rm -rf ../../etc" from <root>/src: 0.3.0 G1 on /etc, real target <parent>/etc G1o): the current result
    is never weaker than 0.3.0 on the real target."""
    return pred_prot(case, old, new, oracle, want="cwdfix")


def pred_g10(case, old, new, oracle):
    """G10 is the only difference: (1) the command text contains "playwright" (case-insensitive);
    (2) the current code without INJECT_RULE gives rule G10 and equals new;
    (3) the current code with gate.ruleActions.G10 = "off" merged into a copy of case["cfg"] equals old."""
    command = case.get("command")
    if not isinstance(command, str) or "playwright" not in command.lower():
        return False
    if new.get("rule") != "G10":
        return False
    gate = _mod("rg_gate")
    cfg = json.loads(json.dumps(case.get("cfg") or {}))
    cur = gate.evaluate(command, case["shell"], case["root"], case["home"], cfg)
    if cur.get("rule") != "G10" or cur.get("decision") != new.get("decision"):
        return False
    off = json.loads(json.dumps(case.get("cfg") or {}))
    actions = dict(off.get("ruleActions")) if isinstance(off.get("ruleActions"), dict) else {}
    actions["G10"] = "off"
    off["ruleActions"] = actions
    prev = gate.evaluate(command, case["shell"], case["root"], case["home"], off)
    return prev.get("decision") == old.get("decision") and prev.get("rule") == old.get("rule")


ALLOWED_DIFF = {"prot": pred_prot, "cwdfix": pred_cwdfix, "g10": pred_g10}
INJECT_RULE = {}

# Child interpreter: stdin {"hooks", "op": "parse"|"gate", "items"}; stdout one JSON text per item (a list).
_CHILD = (
    "import json, sys\n"
    "spec = json.loads(sys.stdin.buffer.read().decode('utf-8'))\n"
    "sys.path.insert(0, spec['hooks'])\n"
    "import rg_shparse, rg_gate\n"
    "out = []\n"
    "for it in spec['items']:\n"
    "    if spec['op'] == 'parse':\n"
    "        out.append(json.dumps(rg_shparse.parse(it[0], it[1], it[2]), ensure_ascii=False))\n"
    "    else:\n"
    "        r = rg_gate.evaluate(it[0], it[1], it[2], it[3], it[4])\n"
    "        out.append(json.dumps({'decision': r.get('decision'), 'rule': r.get('rule')}))\n"
    "sys.stdout.buffer.write(json.dumps(out).encode('utf-8'))\n"
)


def _mod(name):
    if HOOKS_DIR not in sys.path:
        sys.path.append(HOOKS_DIR)
    return importlib.import_module(name)


def _old(op, items):
    """Results of the 0.3.0 copy for items (op "parse": JSON texts; op "gate": dicts)."""
    if not items:
        return []
    spec = {"hooks": SNAPSHOT_HOOKS, "op": op, "items": items}
    p = subprocess.run([sys.executable, "-I", "-B", "-c", _CHILD], input=json.dumps(spec).encode("utf-8"),
                       capture_output=True, timeout=CHILD_TIMEOUT, cwd=SNAPSHOT_HOOKS)
    if p.returncode != 0:
        raise RuntimeError("0.3.0 child exit %d: %s" % (p.returncode, p.stderr.decode("utf-8", "replace")[-300:]))
    texts = json.loads(p.stdout.decode("utf-8"))
    if len(texts) != len(items):
        raise RuntimeError("0.3.0 child returned %d results for %d items" % (len(texts), len(items)))
    return texts if op == "parse" else [json.loads(t) for t in texts]


def oracle(items):
    """0.3.0 evaluate results for [(command, shell, root, home, cfg), ...] (the predicates' re-query)."""
    return _old("gate", [list(it) for it in items])


# ---------------------------------------------------------------- inputs

def _excluded_files():
    names = set()
    try:
        with open(IDS_2C, encoding="utf-8") as f:
            for raw in f:
                s = raw.strip()
                if s:
                    try:
                        names.add(os.path.basename(json.loads(s)["file"]))
                    except (ValueError, KeyError, TypeError):
                        pass
    except OSError:
        pass
    return names


def _has_token(o):
    if isinstance(o, str):
        return any(t in o for t in _TOKEN_MARKS)
    if isinstance(o, list):
        return any(_has_token(x) for x in o)
    if isinstance(o, dict):
        return any(_has_token(k) or _has_token(v) for k, v in o.items())
    return False


def _case_files():
    skip = _excluded_files()
    names = sorted(n for n in os.listdir(CASES_DIR)
                   if n.endswith(".jsonl") and (n == "gate.jsonl" or n == "shparse.jsonl" or n.startswith("p2_"))
                   and n not in skip)
    return [os.path.join(CASES_DIR, n) for n in names]


def _corpus_cases():
    """([(command, shell, root, home, cfg)], [(command, shell, depth)]) from the case files."""
    gates, parses = [], []
    for path in _case_files():
        with open(path, encoding="utf-8") as f:
            for raw in f:
                s = raw.strip()
                if not s or s.startswith("#"):
                    continue
                try:
                    c = json.loads(s)
                except ValueError:
                    continue
                if not isinstance(c, dict) or c.get("kind") != "pyfunc" or c.get("expectFail"):
                    continue
                if any(k in c for k in ("patch", "setup", "caps", "kwargs")):
                    continue
                args = c.get("args")
                if not isinstance(args, list) or _has_token(args) or not args or not isinstance(args[0], str):
                    continue
                if c.get("module") == "rg_gate" and c.get("func") == "evaluate" and len(args) == 5:
                    cfg = args[4] if isinstance(args[4], dict) else {}
                    gates.append((args[0], args[1], args[2], args[3], cfg))
                    depth = cfg.get("maxUnwrapDepth", 2)
                    parses.append((args[0], args[1], depth if isinstance(depth, int) else 2))
                elif c.get("module") == "rg_shparse" and c.get("func") == "parse" and len(args) == 3:
                    parses.append((args[0], args[1], args[2]))
    return gates, parses


def _benign_rows():
    rows = []
    with open(BENIGN, encoding="utf-8", newline="") as f:
        for line in f.read().split("\n"):
            if not line or line.startswith("#"):
                continue
            cols = line.split("\t")
            if len(cols) == 4 and cols[0] in ("bash", "pwsh") and cols[3]:
                rows.append((cols[0], cols[3]))
    return rows


def _fuzz_rows():
    if SCRIPTS_DIR not in sys.path:
        sys.path.append(SCRIPTS_DIR)
    fz = importlib.import_module("hooktest_fuzzcrash")
    rows = []
    for seed in range(FUZZ_SEEDS):
        cmd = fz.fuzz_input(seed)
        rows.append(("bash", cmd))
        rows.append(("pwsh", cmd))
    return rows


# Commands that exercise every redirection form (parse_strip "redir").
REDIR_ROWS = (
    ("bash", "echo hi > a.txt"), ("bash", "echo hi >> a.txt"), ("bash", "echo hi >| a"), ("bash", "ls &> o"),
    ("bash", "ls &>> o"), ("bash", "ls 2> e 2>> f"), ("bash", "ls 2>&1 >&2 >&-"), ("bash", "cat < in > out"),
    ("bash", "cat <<EOF > out\nx\nEOF"), ("bash", "cat <<< s > o"), ("bash", "echo > 'q f'"), ("bash", "> bare"),
    ("bash", "{ echo; } > grp"), ("bash", "X=1 > f"), ("bash", "ls >&file"), ("bash", "exec 3<> rw"),
    ("bash", "bash -c 'echo x > n.txt'"), ("bash", "cmd /c \"echo hi > a.txt\""), ("bash", "echo $(ls > in) > out"),
    ("bash", "echo 'unterminated > x"), ("pwsh", "echo hi > out.txt"), ("pwsh", "ls *> all"),
    ("pwsh", "ls > $null"), ("pwsh", "ls 2>&1 3> e"), ("pwsh", "pwsh -Command 'echo a > b'"),
)


def _parse_rows(which):
    if which == "corpus":
        return [(sh, c, d) for c, sh, d in _corpus_cases()[1]]
    if which == "benign":
        return [(sh, c, 2) for sh, c in _benign_rows()]
    if which == "fuzz":
        return [(sh, c, 2) for sh, c in _fuzz_rows()]
    if which == "redir":
        return [(sh, c, 2) for sh, c in REDIR_ROWS]
    if which == "all":
        return sum((_parse_rows(w) for w in ("corpus", "benign", "fuzz", "redir")), [])
    raise ValueError("which must be corpus | benign | fuzz | redir | all: %r" % (which,))


def _gate_rows(which):
    """[(command, shell, root, home, cfg)]."""
    if which == "corpus":
        return _corpus_cases()[0]
    if which == "benign":
        return [(c, sh, ROOT, HOME, dict(CFG)) for sh, c in _benign_rows()]
    if which == "fuzz":
        return [(c, sh, ROOT, HOME, dict(CFG)) for sh, c in _fuzz_rows()]
    if which == "cwd":
        return [(c, sh, ROOT, HOME, dict(CFG)) for sh, c in CWD_COMMANDS]
    if which == "all":
        return sum((_gate_rows(w) for w in ("corpus", "benign", "fuzz", "cwd")), [])
    raise ValueError("which must be corpus | benign | fuzz | cwd | all: %r" % (which,))


def _is_nt_root(root):
    return "\\" in root or (len(root) >= 2 and root[1] == ":")


def mode_cwd(root, mode):
    """The session directory of a cwd mode for root (None: no cwd key)."""
    if mode == "none" or not isinstance(root, str) or not root:
        return None
    sep = "\\" if _is_nt_root(root) else "/"
    base = root.rstrip("\\/") or root
    if mode == "root":
        return root
    if mode == "sub":
        return base + sep + "src"
    if mode == "wt":
        return sep.join((base, ".claude", "worktrees", "agent-x"))
    if mode == "out":
        k = max(base.rfind("/"), base.rfind("\\"))
        parent = base[:k] if k > 0 else base
        return parent + sep + "other"
    raise ValueError("cwd mode must be root | sub | wt | out | none | all: %r" % (mode,))


# ---------------------------------------------------------------- checks

def parse_equiv(which):
    """parse() of the current code equals the 0.3.0 copy's, JSON text byte for byte."""
    sp = _mod("rg_shparse")
    rows = _parse_rows(which)
    old = _old("parse", [[c, sh, d] for sh, c, d in rows])
    mismatch, count = [], 0
    for (sh, c, d), o in zip(rows, old):
        if json.dumps(sp.parse(c, sh, d), ensure_ascii=False) != o:
            count += 1
            if len(mismatch) < LIST_CAP:
                mismatch.append([sh, c, d])
    return {"mismatch": mismatch, "count": count, "checked": len(rows)}


def _strip(res):
    out = dict(res)
    out.pop("redirects", None)
    segs = []
    for seg in out.get("segments", []):
        seg = dict(seg)
        seg.pop("redirects", None)
        segs.append(seg)
    out["segments"] = segs
    return out


def parse_strip(which="all"):
    """parse(c) == parse_ex(c) with the "redirects" keys removed, and parse_ex adds exactly those keys."""
    sp = _mod("rg_shparse")
    rows = _parse_rows(which)
    mismatch, count = [], 0
    for sh, c, d in rows:
        ex = sp.parse_ex(c, sh, d)
        plain = sp.parse(c, sh, d)
        ok = (isinstance(ex.get("redirects"), list)
              and all(isinstance(s.get("redirects"), list) for s in ex.get("segments", []))
              and json.dumps(_strip(ex), ensure_ascii=False) == json.dumps(plain, ensure_ascii=False))
        if not ok:
            count += 1
            if len(mismatch) < LIST_CAP:
                mismatch.append([sh, c, d])
    return {"mismatch": mismatch, "count": count, "checked": len(rows)}


def _fmt(r):
    return "%s/%s" % (r.get("decision") or "none", r.get("rule") or "none")


def gate_equiv(which, cwd_mode="all"):
    """rg_gate.evaluate of the current code against the 0.3.0 copy, per cwd mode (see the module docstring)."""
    gate = _mod("rg_gate")
    modes = CWD_MODES if cwd_mode == "all" else (cwd_mode,)
    base = _gate_rows(which)
    items, meta = [], []
    for mode in modes:
        for c, sh, root, home, cfg in base:
            cfg2 = dict(cfg)
            cwd = mode_cwd(root, mode)
            if cwd is not None:
                cfg2["cwd"] = cwd
            items.append([c, sh, root, home, cfg2])
            meta.append({"command": c, "shell": sh, "root": root, "home": home, "cfg": cfg2, "mode": mode,
                         "cwd": cwd})
    old = _old("gate", items)
    mismatch, count = [], 0
    allowed = {name: [] for name in ALLOWED_DIFF}
    allowed_count = {name: 0 for name in ALLOWED_DIFF}
    for it, case, o in zip(items, meta, old):
        r = gate.evaluate(it[0], it[1], it[2], it[3], json.loads(json.dumps(it[4])))
        new = {"decision": r.get("decision"), "rule": INJECT_RULE.get(r.get("rule"), r.get("rule"))}
        if new == o:
            continue
        entry = [case["mode"], case["shell"], case["command"], _fmt(o), _fmt(new)]
        for name, pred in ALLOWED_DIFF.items():
            if pred(case, o, new, oracle):
                allowed_count[name] += 1
                if len(allowed[name]) < LIST_CAP:
                    allowed[name].append(entry)
                break
        else:
            count += 1
            if len(mismatch) < LIST_CAP:
                mismatch.append(entry)
    return {"mismatch": mismatch, "count": count, "allowed": allowed, "allowedCount": allowed_count,
            "checked": len(items)}


def snapshot_sha():
    """compat_0_3_0/SOURCE.txt "<sha1>  <path>" lines against the copied files."""
    bad, files = [], 0
    try:
        with open(os.path.join(SNAPSHOT, "SOURCE.txt"), encoding="utf-8") as f:
            lines = f.read().splitlines()
    except OSError as e:
        return {"bad": ["SOURCE.txt: %s" % type(e).__name__], "files": 0}
    for line in lines:
        parts = line.split()
        if len(parts) != 2 or len(parts[0]) != 40 or any(ch not in "0123456789abcdef" for ch in parts[0]):
            continue
        files += 1
        path = os.path.join(SNAPSHOT, *parts[1].split("/"))
        try:
            with open(path, "rb") as f:
                got = hashlib.sha1(f.read()).hexdigest()
        except OSError:
            bad.append([parts[1], "missing"])
            continue
        if got != parts[0]:
            bad.append([parts[1], got])
    if files == 0:
        bad.append("SOURCE.txt: no sha1 lines")
    return {"bad": bad, "files": files}


if __name__ == "__main__":
    print(json.dumps({"snapshot": snapshot_sha()}))
