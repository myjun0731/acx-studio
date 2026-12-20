#!/usr/bin/env python
"""Hook test helper (act-prd-phase2 design 2.3, D-07/D-08/D-21, TASK-16): masking property, timing and rule order.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); rg_mask is loaded at call time through importlib. A rule variant (inject) is
installed into rg_mask._RULES only inside the call and put back in try/finally ("restored": true afterwards).

  inject (named fixed variants only; a regex object cannot travel in a JSON case):
    None                 the shipped rules
    "cookie_narrow"      #17 cookie value class without the RFC 6265 quoted value (leaks '"quoted"')
    "cookie_before_kv"   #17 moved in front of #5 _mask_kv (drops the ';' after a quoted value)
    "registry_two_gap"   #16 written with two capped character gaps (tool .. login .. -p)
    "url8_v015"          #8 as shipped in runguard 0.1.5 (quadratic on "://a:" runs)

  mask_property(inject=None)   {"leaks": [[template, candidate, output], ..], "checked": n}: reference equivalence,
                               summarize(T(c)) == summarize(T("S3cretPw")) and the reference holds no "S3cretPw"
                               (8 candidates x 10 templates = 80)
  mask_timing(inject=None, limit=10)
                               {"over": [name, ..], "ratios": {name: r}, "ms": {name: ms}, "benignMs", "limit",
                               "restored"}: per adversarial input of exactly 4,096 chars, median of 7 timed runs of
                               rg_mask.mask over the median of 7 runs on the benign 4,096-char input, measured
                               alternately in the same process (machine speed cancels out); over = ratio > limit
  gap_lint(inject=None)        {"violations": [[rule index, gap count, pattern head], ..]}: a rule pattern holding
                               two or more capped negated-class gaps ([^..]{0,N})
  mask_order(inject=None)      {"out": summarize(ORDER_INPUT, 200), "restored"}
  mask_linear(inject=None, limit=30)
                               {"over": [name, ..], "ratios": {name: r}, "restored"}: time(200,000 chars) /
                               time(20,000 chars), median of 3, per adversarial input; over = ratio > limit.
                               An input whose 20,000-char time already shows super-linear growth against a
                               6,667-char run is not run at 200,000 chars (it could take minutes); its ratio is
                               extrapolated from the two shorter runs and marked with "est" in "ratios".
"""
import importlib
import math
import os
import re
import statistics
import sys
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")

REFERENCE = "S3cretPw"
CANDIDATES = ["S3cretPw", "p@ss:w0rd", "a1b2c3d4", "X_Y-Z.9", "\u00c4\u00f6\u00dc\u00df123", "tok%2Fen", '"quoted"',
              "0"]
TEMPLATES = ["x DB_PASS={c} y", "x DB_PASS='{c}' y", "sshpass -p {c} ssh h", "sshpass -p '{c}' ssh h",
             "docker login -u u -p {c} reg", "docker login -u u -p '{c}' reg", "Cookie: sid={c}; Path=/",
             "curl -H 'Cookie: sid={c}' x", "git clone https://u:{c}@host/r", 'git clone "https://u:{c}@host/r"']
ORDER_INPUT = "curl -H 'Cookie: token=\"q v\"; b=1' x"

TIMING_CHARS = 4096
LINEAR_SMALL = 20000
LINEAR_LARGE = 200000
BENIGN_UNIT = "git status && ls -la src/ | grep foo; echo done "
# (name, prefix, repeated unit): analysis AC-007-5's six inputs (one per new or changed rule) and, for linearity
# only, the 0.1.5 #8 run (design 2.10(c) auxiliary input; the sensitivity of mask_linear rests on it).
ADVERSARIAL = [("upperkey", "", "A_KEY"), ("kv", "", "A="), ("sshpass", "sshpass ", "-p "),
               ("registry", "", "docker login "), ("cookie", "cookie: ", "a=a; "), ("urlcred", "x://u:", "@")]
LINEAR_EXTRA = [("urlrun", "", "://a:")]

TIMING_RUNS = 7
TIMING_INNER = 3
LINEAR_RUNS = 3
LINEAR_PROBE = 6667            # super-linear guard: ~3x below LINEAR_SMALL
LINEAR_GUARD = 6.0             # t(20,000)/t(6,667) above this (linear 3, quadratic 9) skips the 200,000 run

_GAP = re.compile(r"\[\^[^\]]*\]\{0,\d+\}")
_COOKIE_PAIR_NARROW = re.compile(r"([A-Za-z0-9_.!#$%&*+^`|~-]{1,256}=)(?:[^;\s\"',]{1,4096})")
_REGISTRY_TWO_GAP = re.compile(r"(?i)(\b(?:docker|podman|helm|nerdctl)\b[^\n]{0,300}?\blogin\b[^\n]{0,300}?\s-p\s+)"
                               r"(?!\*\*\*)\S+")
_URL8_V015 = re.compile(r"(://[^:/\s@]+:)[^@\s]+@")
INJECTS = ("cookie_narrow", "cookie_before_kv", "registry_two_gap", "url8_v015")


def _rg_mask():
    if HOOKS_DIR not in sys.path:
        sys.path.append(HOOKS_DIR)
    return importlib.import_module("rg_mask")


def _index(rules, pred, what):
    for i, (rx, _repl) in enumerate(rules):
        if pred(rx):
            return i
    raise ValueError("rg_mask._RULES has no %s rule (inject needs the 2.2.4 rules)" % what)


def _variant(m, inject):
    """A new rule list for the named variant, built from the shipped m._RULES (which is left untouched)."""
    rules = list(m._RULES)
    if inject is None:
        return rules
    if inject not in INJECTS:
        raise ValueError("inject must be None or one of %s: %r" % (", ".join(INJECTS), inject))
    cookie = _index(rules, lambda rx: rx is not None and rx is getattr(m, "_COOKIE", None), "#17 cookie")
    if inject == "cookie_narrow":
        rules[cookie] = (rules[cookie][0], lambda mt: _COOKIE_PAIR_NARROW.sub(r"\1" + m.MASK, mt.group(0)))
    elif inject == "cookie_before_kv":
        entry = rules.pop(cookie)
        rules.insert(_index(rules, lambda rx: rx is None, "#5 _mask_kv"), entry)
    elif inject == "registry_two_gap":
        i = _index(rules, lambda rx: rx is not None and "nerdctl" in rx.pattern, "#16 registry")
        rules[i] = (_REGISTRY_TWO_GAP, rules[i][1])
    else:
        i = _index(rules, lambda rx: rx is not None and rx.pattern.startswith("(://"), "#8 URL credential")
        rules[i] = (_URL8_V015, rules[i][1])
    return rules


class _Injected:
    """Install a variant into rg_mask._RULES for the with-block; restore the original list object afterwards."""

    def __init__(self, inject):
        self.inject = inject
        self.restored = None

    def __enter__(self):
        self.m = _rg_mask()
        self.saved = self.m._RULES
        rules = _variant(self.m, self.inject)
        if self.inject is not None:
            self.m._RULES = rules
        return self.m

    def __exit__(self, *exc):
        self.m._RULES = self.saved
        self.restored = self.m._RULES is self.saved
        return False


def _text(prefix, unit, n):
    """prefix + unit repeated, cut to exactly n chars."""
    reps = (n - len(prefix)) // len(unit) + 2
    return (prefix + unit * reps)[:n]


def mask_property(inject=None):
    leaks, checked = [], 0
    with _Injected(inject) as m:
        for t in TEMPLATES:
            ref = m.summarize(t.replace("{c}", REFERENCE), 200)
            for c in CANDIDATES:
                checked += 1
                out = m.summarize(t.replace("{c}", c), 200)
                if out != ref or REFERENCE in ref:
                    leaks.append([t, c, out])
    return {"leaks": leaks, "checked": checked}


def _timed(fn, text, inner):
    t0 = time.perf_counter()
    for _ in range(inner):
        fn(text)
    return (time.perf_counter() - t0) / inner


def mask_timing(inject=None, limit=10):
    benign = _text("", BENIGN_UNIT, TIMING_CHARS)
    inputs = [(name, _text(prefix, unit, TIMING_CHARS)) for name, prefix, unit in ADVERSARIAL]
    ratios, ms, over = {}, {}, []
    g = _Injected(inject)
    with g as m:
        m.mask(benign)                                  # warm the regex cache
        for _name, text in inputs:
            m.mask(text)
        num = {name: [] for name, _ in inputs}
        den = []
        for _ in range(TIMING_RUNS):                    # numerator and denominator alternate (same machine state)
            den.append(_timed(m.mask, benign, TIMING_INNER))
            for name, text in inputs:
                num[name].append(_timed(m.mask, text, TIMING_INNER))
                den.append(_timed(m.mask, benign, TIMING_INNER))
    base = statistics.median(den)
    for name, _text_ in inputs:
        med = statistics.median(num[name])
        r = med / base if base > 0 else float("inf")
        ratios[name] = round(r, 2)
        ms[name] = round(med * 1000, 3)
        if r > limit:
            over.append(name)
    return {"over": over, "ratios": ratios, "ms": ms, "benignMs": round(base * 1000, 3), "limit": limit,
            "restored": g.restored}


def gap_lint(inject=None):
    violations = []
    with _Injected(inject) as m:
        rules = list(m._RULES)
    for i, (rx, _repl) in enumerate(rules):
        if rx is None:
            continue
        n = len(_GAP.findall(rx.pattern))
        if n >= 2:
            violations.append([i, n, rx.pattern[:80]])
    return {"violations": violations}


def mask_order(inject=None):
    g = _Injected(inject)
    with g as m:
        out = m.summarize(ORDER_INPUT, 200)
    return {"out": out, "restored": g.restored}


def _median_time(fn, text, runs):
    return statistics.median(_timed(fn, text, 1) for _ in range(runs))


def mask_linear(inject=None, limit=30):
    ratios, over = {}, []
    g = _Injected(inject)
    with g as m:
        for name, prefix, unit in ADVERSARIAL + LINEAR_EXTRA:
            small = _text(prefix, unit, LINEAR_SMALL)
            m.mask(small)
            t_probe = _median_time(m.mask, _text(prefix, unit, LINEAR_PROBE), LINEAR_RUNS)
            t_small = _median_time(m.mask, small, LINEAR_RUNS)
            growth = t_small / t_probe if t_probe > 0 else 0.0
            if growth > LINEAR_GUARD:
                # power-law extrapolation from 6,667 -> 20,000 chars to 20,000 -> 200,000 chars
                # (exponent > 1.63 here, so the extrapolated ratio is > 42 and the input is over any limit <= 42)
                exp = math.log(growth) / math.log(LINEAR_SMALL / LINEAR_PROBE)
                r = (LINEAR_LARGE / LINEAR_SMALL) ** exp
                ratios[name] = "%.1f est" % r
            else:
                t_large = _median_time(m.mask, _text(prefix, unit, LINEAR_LARGE), LINEAR_RUNS)
                r = t_large / t_small if t_small > 0 else float("inf")
                ratios[name] = round(r, 2)
            if r > limit:
                over.append(name)
    return {"over": over, "ratios": ratios, "restored": g.restored}
