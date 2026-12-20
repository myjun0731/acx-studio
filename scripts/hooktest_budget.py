#!/usr/bin/env python
"""Hook test helper (act-prd-phase2 design 2.5.5 and D-22, TASK-13): the P0 call budget of the gate property helpers.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); the property helpers and the runguard modules are loaded at call time through
importlib (design D-01: this is the one helper allowed to reach every other helper). rg_gate functions are wrapped
only inside the pyfunc child process and always put back in a finally block (ADR-004).

  budget(cap=400000, ratio=3.0)
        {"over": [..], "calls": {helper: n}, "total", "perCallRatio", "seconds": {helper: s}, "baseUs", "restored"}
        (AC-003-6). COUNTED (rg_gate.evaluate, _interp_source, _reads_stdin) are replaced by counting wrappers, then
        the REGISTRY helpers run in order in this one process.
          calls         counted calls made while each helper ran ("<module>.<func>")
          total         sum of calls
          perCallRatio  (seconds / calls over every helper except LINEAR) / (seconds / calls of the base workload);
                        the base workload is BASE_COMMANDS x BASE_REPEAT evaluate calls, the median of BASE_ROUNDS
                        rounds, timed under the same wrappers in the same process
          over          "total N > cap C", "perCallRatio R > ratio X", "missing <helper>", "<helper> raised <Exc>",
                        "uncounted rg_gate.<name>" (a COUNTED function is gone or not callable: its calls would
                        silently drop out of the budget)
          restored      the three rg_gate attributes are the original objects after the run
        linear runs its timing in child interpreters (hooktest_fuzzcrash), so its counted calls are 0 here.
"""
import importlib
import os
import sys
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
ROOT, HOME = "/w/proj", "/hm/u"

# Design 2.5.5 order: (module, function, kwargs). The last entry needs TASK-12/13 helpers to exist.
REGISTRY = (
    ("hooktest_interp", "stdin_options", {}),
    ("hooktest_optprop", "opt_mutants", {}),
    ("hooktest_optprop", "stdin_diff", {}),
    ("hooktest_optprop", "inline_extract", {}),
    ("hooktest_backstopprop", "inline_options", {}),
    ("hooktest_gatefuzz", "monotone", {}),
    ("hooktest_gatefuzz", "mutants", {}),
    ("hooktest_fuzzcrash", "crash", {}),
    ("hooktest_fuzzcrash", "linear", {}),
)
LINEAR = "hooktest_fuzzcrash.linear"  # timing-bound helper left out of perCallRatio (design D-22 (b))
COUNTED = ("evaluate", "_interp_source", "_reads_stdin")

# Base workload (design D-22): fixed harmless commands, evaluated BASE_REPEAT times each, median of BASE_ROUNDS.
BASE_COMMANDS = ("ls -la", "git status", "echo hello", "cat README.md", "python -V", "grep -rn foo src", "npm test",
                 "cd src && ls", "pwd", "git log --oneline -5")
BASE_REPEAT = 200
BASE_ROUNDS = 5


def _mod(name):
    for d in (HOOKS_DIR, os.path.join(REPO, "scripts")):
        if d not in sys.path:
            sys.path.append(d)
    return importlib.import_module(name)


def _wrap(gate, counter):
    """Replace COUNTED on gate with counting wrappers; returns the saved originals."""
    saved = {}
    for name in COUNTED:
        orig = getattr(gate, name, None)
        if not callable(orig):
            continue
        saved[name] = orig

        def make(orig=orig):
            def counting(*a, **k):
                counter[0] += 1
                return orig(*a, **k)
            return counting
        setattr(gate, name, make())
    return saved


def _base(gate, counter):
    """Seconds per counted call of the base workload (median of BASE_ROUNDS rounds)."""
    per = []
    for _ in range(BASE_ROUNDS):
        c0, t = counter[0], time.perf_counter()
        for _ in range(BASE_REPEAT):
            for cmd in BASE_COMMANDS:
                gate.evaluate(cmd, "bash", ROOT, HOME, {})
        dt, dc = time.perf_counter() - t, counter[0] - c0
        per.append(dt / max(dc, 1))
    per.sort()
    return per[len(per) // 2]


def budget(cap=400000, ratio=3.0):
    """P0 call budget (design 2.5.5, D-22, AC-003-6); see the module docstring."""
    gate = _mod("rg_gate")
    counter = [0]
    saved = _wrap(gate, counter)
    over, calls, seconds = ["uncounted rg_gate." + n for n in COUNTED if n not in saved], {}, {}
    try:
        base = _base(gate, counter)
        for module, func, kwargs in REGISTRY:
            label = module + "." + func
            try:
                fn = getattr(_mod(module), func)
            except (ImportError, AttributeError):
                over.append("missing " + label)
                calls[label] = 0
                continue
            c0, t = counter[0], time.perf_counter()
            try:
                fn(**kwargs)
            except Exception as e:
                over.append("%s raised %s" % (label, type(e).__name__))
            seconds[label] = round(time.perf_counter() - t, 3)
            calls[label] = counter[0] - c0
    finally:
        for name, orig in saved.items():
            setattr(gate, name, orig)
    restored = all(getattr(gate, name, None) is orig for name, orig in saved.items())
    total = sum(calls.values())
    timed = [k for k in calls if k != LINEAR]
    n_timed = sum(calls[k] for k in timed)
    per_call = sum(seconds.get(k, 0.0) for k in timed) / n_timed if n_timed else 0.0
    per_ratio = round(per_call / base, 3) if base > 0 else 0.0
    if total > cap:
        over.append("total %d > cap %d" % (total, cap))
    if per_ratio > ratio:
        over.append("perCallRatio %.3f > ratio %s" % (per_ratio, ratio))
    if not restored:
        over.append("rg_gate not restored")
    return {"over": over, "calls": calls, "total": total, "perCallRatio": per_ratio, "seconds": seconds,
            "baseUs": round(base * 1e6, 2), "restored": restored}
