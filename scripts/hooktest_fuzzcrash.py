#!/usr/bin/env python
"""Hook test helper (act-prd-phase2 design 2.5.4, TASK-13): gate P3 crash fuzzing and P4 linearity.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); the runguard modules are loaded at call time through importlib, so a pyfunc
`patch` on rg_gate.* reaches the module object evaluated here. Nothing is swapped: both functions only call the gate.

  crash(n=5000)
        {"bad": [..<=50], "n", "checked", "internalChecked"}: P3 (AC-003-4). For each seed index 0..n-1 random.Random(index) draws a
        length 1..80 and fills it from CHARSET, mixing a FRAGMENTS item in with probability 0.15 (the text is cut to
        the drawn length). The command is judged by rg_gate.evaluate(cmd, "bash", ...) and must return a dict whose
        keys are exactly {"decision", "rule"} with decision in {None, "ask", "deny"}. evaluate turns any internal
        exception into a G0 deny, which would hide a crash, so the same text also runs through rg_gate._rules (the
        body evaluate wraps) and an exception there is a finding too. _rules is read without a default: a renamed body
        raises AttributeError here instead of silently dropping the internal check.
          bad  [index, command, reason]
          internalChecked  commands that also went through rg_gate._rules (a case asserts it equals n)
  linear(limit=30)
        {"over": [..], "ratios": {name: float}, "capped": [..], "limit"}: P4 (AC-003-5). For each LINEAR_INPUTS shape
        the median of 3 rg_gate.evaluate times on the 200,000-character text over the median on the 20,000-character
        text must be <= limit (about 10 when linear, about 100 when quadratic).
          over    names whose ratio is above limit, or whose large input did not finish in time (capped)
          capped  names whose large runs passed the deadline min(WALL_CAP, max(2 s, 6 x limit x small median)); the
                  run is left in a daemon thread and its ratio is the lower bound elapsed / small median
"""
import importlib
import os
import random
import subprocess
import sys
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
SCRIPTS_DIR = os.path.join(REPO, "scripts")
LIST_CAP = 50
ROOT, HOME = "/w/proj", "/hm/u"
DECISIONS = (None, "ask", "deny")

# Analysis REQ-003 AC-003-4 character set and grammar fragments, plus the backstop/interpreter fragments of 2.5.4.
CHARSET = "abcdefghijklmnopqrstuvwxyz -/'\"$();|&<>`{}*~"
FRAGMENTS = ("rm -rf ", "sudo ", "$(", "`", "| sh", "bash -c '", "; ", "&& ", "<<EOF\n", "cd ..", "~/",
             'python -c "', "node -pe '", "perl -le '", "os.system(", "subprocess.run([", "q{", "%x{", "py <<EOF\n")
FRAGMENT_P = 0.15
MIN_LEN, MAX_LEN = 1, 80

# P4 shapes (analysis AC-003-5): each builds a command of about n characters.
LINEAR_SIZES = (20000, 200000)
LINEAR_RUNS = 3
WALL_CAP = 20.0  # seconds one shape's child may run before it counts as over (keeps the case under the 60 s timeout)
LINEAR_INPUTS = (
    ("rmargs", lambda n: "rm" + ' "a"' * max(1, (n - 2) // 4)),
    ("parens", lambda n: "(" * (n // 2) + ")" * (n // 2)),
    ("squote", lambda n: "echo '" + "a" * max(1, n - 7) + "'"),
    ("pyprog", lambda n: 'python -c "' + "a;" * max(1, (n - 12) // 2) + '"'),
)


# Child interpreter of linear(): argv = scripts dir, hooks dir, shape name, runs, sizes..; prints "<size> <seconds>"
# per run, flushed, so a killed child still reports the runs it finished. A separate process can be stopped at the
# cap; a thread left running would slow every later measurement in this process.
_CHILD = (
    "import sys, time\n"
    "sys.path[:0] = [sys.argv[1], sys.argv[2]]\n"
    "import hooktest_fuzzcrash as h, rg_gate\n"
    "build = dict(h.LINEAR_INPUTS)[sys.argv[3]]\n"
    "for n in [int(a) for a in sys.argv[5:]]:\n"
    "    cmd = build(n)\n"
    "    for _ in range(int(sys.argv[4])):\n"
    "        t = time.perf_counter()\n"
    "        rg_gate.evaluate(cmd, 'bash', h.ROOT, h.HOME, {})\n"
    "        print(n, time.perf_counter() - t, flush=True)\n"
)


def _mod(name):
    if HOOKS_DIR not in sys.path:
        sys.path.append(HOOKS_DIR)
    return importlib.import_module(name)


def fuzz_input(index):
    """The P3 command of one seed index (deterministic)."""
    rng = random.Random(index)
    length = rng.randint(MIN_LEN, MAX_LEN)
    parts, size = [], 0
    while size < length:
        piece = rng.choice(FRAGMENTS) if rng.random() < FRAGMENT_P else rng.choice(CHARSET)
        parts.append(piece)
        size += len(piece)
    return "".join(parts)[:length]


def _contract(out):
    """Reason the evaluate result breaks the P3 contract, or None."""
    if not isinstance(out, dict):
        return "result type " + type(out).__name__
    if set(out) != {"decision", "rule"}:
        return "keys " + ",".join(sorted(str(k) for k in out))
    if out["decision"] not in DECISIONS:
        return "decision " + repr(out["decision"])
    return None


def crash(n=5000):
    """P3 crash fuzzing (design 2.5.4, AC-003-4); see the module docstring."""
    gate = _mod("rg_gate")
    rules = gate._rules  # no default: the internal check must not disappear with a rename (V218)
    if not callable(rules):
        raise TypeError("rg_gate._rules is not callable")
    bad, checked, internal = [], 0, 0
    for index in range(n):
        cmd = fuzz_input(index)
        checked += 1
        reason = None
        try:
            reason = _contract(gate.evaluate(cmd, "bash", ROOT, HOME, {}))
        except BaseException as e:  # evaluate must never raise
            reason = "evaluate raised %s: %s" % (type(e).__name__, str(e)[:120])
        if reason is None:
            ctx = {"root": ROOT, "home": HOME, "allow": []}
            internal += 1
            try:
                rules(cmd, "bash", ctx, 2, None, None)
            except Exception as e:
                reason = "internal %s: %s" % (type(e).__name__, str(e)[:120])
        if reason is not None and len(bad) < LIST_CAP:
            bad.append([index, cmd, reason])
    return {"bad": bad, "n": n, "checked": checked, "internalChecked": internal}


def _median(xs):
    s = sorted(xs)
    return s[len(s) // 2]


def _measure(name, sizes, runs, timeout):
    """Run one LINEAR_INPUTS shape in a child interpreter; returns ({size: [seconds..]}, timed_out, elapsed)."""
    args = [sys.executable, "-c", _CHILD, SCRIPTS_DIR, HOOKS_DIR, name, str(runs)] + [str(n) for n in sizes]
    start = time.perf_counter()
    proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    try:
        out, _ = proc.communicate(timeout=timeout)
        timed_out = False
    except subprocess.TimeoutExpired:
        proc.kill()
        out, _ = proc.communicate()
        timed_out = True
    elapsed = time.perf_counter() - start
    times = {n: [] for n in sizes}
    for line in (out or "").splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[0].isdigit() and int(parts[0]) in times:
            times[int(parts[0])].append(float(parts[1]))
    return times, timed_out, elapsed


def linear(limit=30):
    """P4 linearity (design 2.5.4, AC-003-5); see the module docstring."""
    small_n, large_n = LINEAR_SIZES
    over, ratios, capped = [], {}, []
    for name, _build in LINEAR_INPUTS:
        times, timed_out, elapsed = _measure(name, LINEAR_SIZES, LINEAR_RUNS, WALL_CAP)
        small, large = times[small_n], times[large_n]
        if len(small) < LINEAR_RUNS:  # the small input alone used the whole cap
            ratios[name] = None
            capped.append(name)
            over.append(name)
            continue
        base = max(_median(small), 1e-6)
        if timed_out or len(large) < LINEAR_RUNS:
            # the large input was still running: its ratio is at least the time it had used
            spent = max(large) if large else elapsed - sum(small)
            ratios[name] = round(spent / base, 2)
            capped.append(name)
            over.append(name)
            continue
        ratio = _median(large) / base
        ratios[name] = round(ratio, 2)
        if ratio > limit:
            over.append(name)
    return {"over": over, "ratios": ratios, "capped": capped, "limit": limit}
