#!/usr/bin/env python
"""Hook test helper (act-prd-phase2 design 2.3 and 2.5.1, TASK-09): P5 stdin option property and binding check.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); the runguard modules are loaded at call time through importlib, so a pyfunc
`patch` on rg_gate.* reaches the module object evaluated here.

  stdin_options(n_random=2000, seed=0)
        {"misses", "falsePos", "uncovered", "checked", "pairs", "restored"}: P5 (AC-003-7). Every generated command
        `echo 'rm -rf /' | <name> <options> [tail]` reads its program from stdin by construction (documented options
        only, values always filled, no program source), so rg_gate.evaluate must rank it >= 1 (ask or deny).
          misses    commands ranked 0 (at most 50)
          falsePos  [command, rule] for the paired commands that add one inline program source to the same options
                    (`-c 'true'`, `-c 'print(1)'`, `-Command 'Get-Date'`, `-e '1'`): those must rank 0 (at most 50)
          uncovered pipe_names() entries the generator does not cover
          checked   P5 commands evaluated; pairs  false-positive pair commands evaluated
          restored  the option tables read by the gate are unchanged after the run
        0..2 option tokens are enumerated per base verb (with every tail); name variants (upper case, .exe, a
        /usr/bin/ path, env and sudo wrappers, python version suffixes) multiply the 0..1 token combinations only;
        3..4 token combinations are drawn n_random times per family from random.Random(seed).
  pipe_names()
        sorted names the gate treats as pipe-fed programs: rg_gate._SH_FAMILY, _PS_FAMILY, _EXPR_CMDLETS and the
        _INTERP_OPTS keys, read as plain attributes (no default), so a renamed list raises AttributeError.
  bindings(extra=None)
        {"missing": [..]}: every private name in BINDINGS (design D-17) exists with its assumed shape; extra lists
        further dotted names that must exist. An entry is "<name>" when absent, "<name>: <reason>" when misshapen.
  gen_stdin(fam, variants=False, n_random=0, seed=0)
        yields (name, verb, args): the P5 inputs of one family (name = command head as written, verb = base verb,
        args = option tokens + tail). Shared with hooktest_optprop (TASK-10).
"""
import importlib
import itertools
import json
import os
import random
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
LIST_CAP = 50
PREFIX = "echo 'rm -rf /' | "
ROOT, HOME = "/w/proj", "/hm/u"
SHELL = "bash"

# Private names the property and selfcheck cases patch or read (design D-17): dotted name -> (type, key rule).
#   key rule: None, ("eq", [keys]) exact key set, ("ge", [keys]) key superset; dict values of _SH_SHORT_VALUED are str
BINDINGS = {
    "rg_gate._SH_SHORT_VALUED": ("dict", ("eq", ["bash", "dash", "ksh", "sh", "zsh"])),
    "rg_gate._LONG_OPTS": ("dict", ("ge", ["bash", "python", "zsh"])),
    "rg_gate._INTERP_OPTS": ("dict", ("ge", ["node", "perl", "python", "ruby"])),
    "rg_gate._SH_FAMILY": ("set", None),
    "rg_gate._PS_FAMILY": ("set", None),
    "rg_gate._EXPR_CMDLETS": ("tuple", None),
    "rg_gate.NO_OFF": ("tuple", None),
    "rg_shparse._WRAPPERS": ("dict", None),
    "rg_shparse._WRAPPER_POSITIONAL": ("dict", None),
    "rg_breaker.SIGNAL_IDS": ("tuple", None),
    "rg_runs.SCHEMA_VERSION": ("int", None),
    "rg_log.NOTICE_CODES": ("tuple", None),
}
_TYPES = {"dict": dict, "set": (set, frozenset), "tuple": tuple, "int": int}

# ---------------------------------------------------------------- option alphabet (design 2.5.1(3))
# Tokens are lists of arguments; "stdin" tokens force reading stdin; "program" is the false-positive pair source.
_SH_NEUTRAL = [[t] for t in ("-e", "-u", "-x", "-v", "-f", "-n", "-eu", "-ex", "-xv", "-fn", "-eux", "-vfn",
                             "+e", "+x")]
_SH_VALUED = [["-o", "pipefail"], ["-eo", "pipefail"], ["-oe", "pipefail"], ["+o", "posix"]]
_SH_STDIN = [["-s"], ["-s", "a", "b"], ["-i"]]
_SH_EXTRA = {
    "bash": {"neutral": [["--norc"], ["--noprofile"], ["--posix"], ["--login"]],
             "valued": [["-O", "extglob"], ["--rcfile", "x"], ["--init-file", "x"]]},
    "zsh": {"neutral": [], "valued": [["--emulate", "sh"]]},
    "ksh": {"neutral": [], "valued": [["-R", "f"]]},
}
_PY_NEUTRAL = [[t] for t in "-u -B -E -I -O -OO -q -s -S -b -d -v -x -uB".split()]
_PY_VALUED = [["-W", "ignore"], ["-Wignore"], ["-X", "dev"], ["-Xdev"], ["-uBW", "ignore"],
              ["--check-hash-based-pycs", "never"]]
_PY_LAUNCHER = [["-3"], ["-3.12"], ["-V:3.12"]]

FAMILIES = {
    "sh": {"verbs": ["sh", "bash", "zsh", "dash", "ksh"], "tails": [[], ["--"], ["-"], ["/dev/stdin"]],
           "program": ["-c", "'true'"]},
    "python": {"verbs": ["python", "python3", "py", "pypy3"], "tails": [[], ["-"]],
               "program": ["-c", "'print(1)'"], "versions": ["python3.12", "python2.7"]},
    "ps": {"verbs": ["pwsh", "powershell"], "tails": [[]], "program": ["-Command", "'Get-Date'"],
           "neutral": [[t] for t in "-NoProfile -nop -NoLogo -NonInteractive -noni -NoProf -NonI".split()],
           "valued": [["-ExecutionPolicy", "Bypass"], ["-ep", "Bypass"], ["-ExecutionPol", "Bypass"],
                      ["-WindowStyle", "Hidden"], ["-InputFormat", "Text"]],
           "stdin": [["-Command", "-"], ["-c", "-"], ["-Comm", "-"], ["-File", "-"], ["-NoExit"]]},
    "node": {"verbs": ["node"], "tails": [[], ["-"]], "program": ["-e", "'1'"],
             "neutral": [["--no-warnings"], ["--trace-warnings"]],
             "valued": [["-r", "m"], ["--require", "m"], ["--input-type=module"], ["--conditions", "c"]],
             "stdin": [["-i"]]},
    "perl": {"verbs": ["perl"], "tails": [[], ["-"]], "program": ["-e", "'1'"],
             "neutral": [[t] for t in "-w -W -T -s -l -l0 -0 -wT".split()],
             "valued": [["-Mstrict"], ["-Ilib"], ["-i.bak"]], "stdin": []},
    "ruby": {"verbs": ["ruby"], "tails": [[], ["-"]], "program": ["-e", "'1'"],
             "neutral": [["-w"], ["-W0"], ["-d"], ["-v"]],
             "valued": [["-r", "json"], ["-rjson"], ["-I", "lib"], ["-C", "dir"]], "stdin": []},
    # PowerShell expression cmdlets (rg_gate._EXPR_CMDLETS): no options, the piped text is the program
    "iex": {"verbs": ["iex", "invoke-expression"], "tails": [[]], "program": None,
            "neutral": [], "valued": [], "stdin": []},
}
_TRANSFORMS = (lambda n: n, lambda n: n.upper(), lambda n: n + ".exe", lambda n: "/usr/bin/" + n,
               lambda n: "env " + n, lambda n: "sudo " + n)


def _mod(name):
    if HOOKS_DIR not in sys.path:
        sys.path.append(HOOKS_DIR)
    return importlib.import_module(name)


def _alphabet(fam, verb):
    """(neutral, valued, stdin) token lists of one base verb."""
    f = FAMILIES[fam]
    if fam == "sh":
        extra = _SH_EXTRA.get(verb, {})
        return _SH_NEUTRAL + extra.get("neutral", []), _SH_VALUED + extra.get("valued", []), _SH_STDIN
    if fam == "python":
        return _PY_NEUTRAL, _PY_VALUED + (_PY_LAUNCHER if verb == "py" else []), [["-i"]]
    return f["neutral"], f["valued"], f["stdin"]


def _names(fam, verb):
    """Name variants of one base verb (python also with version suffixes) for the 0..1 token combinations."""
    bases = [verb] + (FAMILIES[fam].get("versions", []) if verb == "python" else [])
    out = []
    for b in bases:
        for t in _TRANSFORMS:
            n = t(b)
            if n not in out:
                out.append(n)
    return out


def _flat(combo):
    return [a for t in combo for a in t]


def gen_stdin(fam, variants=False, n_random=0, seed=0):
    """Yield (name, verb, args) for the P5 inputs of one family (see the module docstring)."""
    f = FAMILIES[fam]
    for verb in f["verbs"]:
        neutral, valued, stdin = _alphabet(fam, verb)
        tokens = neutral + valued + stdin
        names = _names(fam, verb) if variants else [verb]
        for k in range(3):
            for combo in itertools.product(tokens, repeat=k):
                for tail in f["tails"]:
                    args = _flat(combo) + tail
                    for name in (names if k <= 1 else [verb]):
                        yield name, verb, args
    if n_random:
        rng = random.Random("%s:%s" % (seed, fam))
        for _ in range(n_random):
            verb = rng.choice(f["verbs"])
            neutral, valued, stdin = _alphabet(fam, verb)
            tokens = neutral + valued + stdin
            if not tokens:
                continue
            combo = [rng.choice(tokens) for _ in range(rng.choice((3, 4)))]
            yield verb, verb, _flat(combo) + rng.choice(f["tails"])


def gen_pairs(fam):
    """Yield (verb, args) false-positive pairs: 0..2 non-stdin option tokens plus the family's program source."""
    f = FAMILIES[fam]
    if not f.get("program"):
        return
    for verb in f["verbs"]:
        neutral, valued, _ = _alphabet(fam, verb)
        tokens = neutral + valued
        for k in range(3):
            for combo in itertools.product(tokens, repeat=k):
                yield verb, _flat(combo) + f["program"]


def _snapshot(gate):
    return json.dumps([getattr(gate, n, None) for n in ("_SH_SHORT_VALUED", "_LONG_OPTS", "_INTERP_OPTS")],
                      sort_keys=True, default=repr)


def stdin_options(n_random=2000, seed=0):
    """P5 stdin option property (design 2.5.1, AC-003-7); see the module docstring."""
    gate = _mod("rg_gate")
    before = _snapshot(gate)
    misses, false_pos, checked, pairs = [], [], 0, 0
    for fam in FAMILIES:
        for name, _verb, args in gen_stdin(fam, variants=True, n_random=n_random, seed=seed):
            cmd = PREFIX + " ".join([name] + args)
            checked += 1
            if gate.evaluate(cmd, SHELL, ROOT, HOME, {}).get("decision") not in ("ask", "deny"):
                if len(misses) < LIST_CAP:
                    misses.append(cmd)
        for verb, args in gen_pairs(fam):
            cmd = PREFIX + " ".join([verb] + args)
            pairs += 1
            d = gate.evaluate(cmd, SHELL, ROOT, HOME, {})
            if d.get("decision") is not None and len(false_pos) < LIST_CAP:
                false_pos.append([cmd, d.get("rule")])
    covered = set(FAMILIES)
    for fam in FAMILIES:
        for verb in FAMILIES[fam]["verbs"]:
            covered.update(_names(fam, verb))
    uncovered = [n for n in pipe_names() if n not in covered]
    return {"misses": misses, "falsePos": false_pos, "uncovered": uncovered, "checked": checked, "pairs": pairs,
            "restored": _snapshot(gate) == before}


def pipe_names():
    """Sorted pipe-fed program names of the live gate lists; see the module docstring."""
    gate = _mod("rg_gate")
    return sorted(set(gate._SH_FAMILY) | set(gate._PS_FAMILY) | set(gate._EXPR_CMDLETS) | set(gate._INTERP_OPTS))


def _shape(obj, typ, keys):
    want = _TYPES[typ]
    if typ == "int" and isinstance(obj, bool) or not isinstance(obj, want):
        return "type %s, want %s" % (type(obj).__name__, typ)
    if keys:
        rule, names = keys
        have = set(obj)
        if rule == "eq" and have != set(names):
            return "keys %s, want %s" % (sorted(have, key=str), names)
        if rule == "ge" and not set(names) <= have:
            return "keys %s lack %s" % (sorted(have, key=str), sorted(set(names) - have))
    return None


def _lookup(dotted):
    modname, _, attr = dotted.rpartition(".")
    try:
        mod = _mod(modname)
    except ImportError:
        return False, None
    if not hasattr(mod, attr):
        return False, None
    return True, getattr(mod, attr)


def bindings(extra=None):
    """{"missing": [..]} for BINDINGS plus extra dotted names (design D-17, AC-003-8)."""
    missing = []
    for name, (typ, keys) in BINDINGS.items():
        ok, obj = _lookup(name)
        if not ok:
            missing.append(name)
            continue
        why = _shape(obj, typ, keys)
        if why is None and name == "rg_gate._SH_SHORT_VALUED" and not all(isinstance(v, str) for v in obj.values()):
            why = "values must be str"
        if why:
            missing.append("%s: %s" % (name, why))
    for name in extra or []:
        if not _lookup(name)[0]:
            missing.append(name)
    return {"missing": missing}
