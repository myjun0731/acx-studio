#!/usr/bin/env python
"""Hook test helper (act-prd-phase2 design 2.3, 2.5.2 and 2.5.3, TASK-10): option table mutation, 0.1.5 differential
and the P6a inline program extraction property.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); the runguard modules are loaded at call time through importlib, so a pyfunc
`patch` on rg_gate.* reaches the module object evaluated here. Inputs come from hooktest_interp.gen_stdin (TASK-09).

  opt_mutants()
        {"total", "killed", "survivors", "consistent", "restored", "absent"}: for each entry of MUTATION_TARGETS a copy
        of the gate table with that one entry removed (a letter, a list item) or flipped (a _LONG_OPTS value) replaces
        the module attribute, and the family's generated inputs (0..2 token combinations, no name variants) run
        through the decision function (rg_gate._reads_stdin for the sh family, rg_gate._interp_source otherwise).
        A mutant is killed when one output differs from the unmutated table's output.
          survivors  "<table>:<key>:<entry>" of mutants that changed no output
          consistent total == 21 and every target is present in the live table (absent lists the missing ones)
          restored   the tables are the same objects with the same content after the run
  stdin_diff(n_random=2000, seed=0)
        {"disagree": [..<=50], "checked", "oracleIntact"}: python inputs (the P5 python alphabet plus the program
        sources `-c x`, `-m m`, `script.py` and the unknown long option `--foo`, 0..2 tokens with every tail, plus
        n_random 3..4 token draws from gen_stdin) under the names python, python3, python3.12, py, pypy3:
        rg_gate._reads_stdin(name, args, None) must equal the frozen 0.1.5 oracle _reads_stdin_v015("python", args,
        None). disagree holds [name, args, live, oracle]. oracleIntact is sha1(V015_SRC) == V015_SHA1 (design D-19).
  inline_extract(n_random=2000, seed=0)
        {"misses": [..<=50], "checked"}: P6a (AC-004-6). Every gen_inline input must make rg_gate._interp_source put
        the program text into progs; misses holds [fam, args].
  gen_inline(fam, prog, n_random=0, seed=0)
        yields (verb, args): `<verb> <neutral/valued options 0..2> <program option form> prog [tail]` for fam in
        python, node, perl, ruby; args are unquoted argv tokens (prog is one token, or the rest of a cluster / an
        `--eval=` value). Shared with hooktest_backstopprop (TASK-11), which quotes them into commands.
"""
import copy
import hashlib
import importlib
import itertools
import json
import os
import random
import sys

import hooktest_interp

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
LIST_CAP = 50

# ---------------------------------------------------------------- frozen 0.1.5 oracle (design D-19)
# Verbatim copy of `git show b9cd01c:plugins/runguard/hooks/rg_gate.py` lines 47-161: _reads_stdin (95-161) and every
# constant and helper it reads. Do not edit: stdin_diff checks sha1(V015_SRC) against V015_SHA1 (oracleIntact).
V015_SHA1 = "82e48aba47ef644038042a304ebcbad66d187b8b"
V015_SRC = r'''_STDIN_OPERANDS = {"-", "/dev/stdin", "/proc/self/fd/0", "/dev/fd/0"}
_SH_FAMILY = {"sh", "bash", "zsh", "dash", "ksh"}
_PY_FAMILY = {"python", "python3"}
_PS_FAMILY = {"pwsh", "powershell"}
# Long options known per interpreter: name -> takes a separate value. Any other long option fails closed (stdin).
_LONG_OPTS = {
    "bash": {"--rcfile": True, "--init-file": True, "--login": False, "--noprofile": False, "--norc": False,
             "--posix": False, "--verbose": False, "--version": False, "--help": False, "--restricted": False,
             "--debugger": False, "--dump-strings": False, "--dump-po-strings": False, "--noediting": False,
             "--pretty-print": False},
    "zsh": {"--emulate": True, "--version": False, "--help": False},
    "python": {"--check-hash-based-pycs": True, "--version": False, "--help": False, "--help-env": False,
               "--help-xoptions": False, "--help-all": False},
}
_LONG_OPTS["python3"] = _LONG_OPTS["python"]
# short option letters that take a value, per shell (o/O everywhere; ksh -R file)
_SH_SHORT_VALUED = {"sh": "oO", "bash": "oO", "dash": "oO", "zsh": "oO", "ksh": "oOR"}
# PowerShell host parameters: name -> "program" | "valued" | "switch". Aliases are matched exactly, other spellings
# by unique case-insensitive prefix (as the host does).
_PS_PARAMS = {
    "command": "program", "file": "program", "encodedcommand": "program", "commandwithargs": "program",
    "executionpolicy": "valued", "windowstyle": "valued", "workingdirectory": "valued", "outputformat": "valued",
    "inputformat": "valued", "configurationname": "valued", "configurationfile": "valued", "settingsfile": "valued",
    "custompipename": "valued", "psconsolefile": "valued", "version": "valued", "encodedarguments": "valued",
    "noprofile": "switch", "nologo": "switch", "noninteractive": "switch", "noexit": "switch", "interactive": "switch",
    "login": "switch", "mta": "switch", "sta": "switch", "help": "switch", "noprofileloadtime": "switch",
    "sshservermode": "switch", "servermode": "switch", "socketservermode": "switch", "namedpipeservermode": "switch",
}
_PS_ALIASES = {"c": "command", "f": "file", "e": "encodedcommand", "ec": "encodedcommand", "en": "encodedcommand",
               "cwa": "commandwithargs", "ep": "executionpolicy", "ex": "executionpolicy", "w": "windowstyle",
               "wd": "workingdirectory", "o": "outputformat", "of": "outputformat", "i": "inputformat",
               "if": "inputformat", "config": "configurationname", "settings": "settingsfile", "v": "version",
               "nop": "noprofile", "nol": "nologo", "noni": "noninteractive", "l": "login", "h": "help", "?": "help"}


def _ps_param(arg):
    """Canonical PowerShell host parameter for "-Name" / "/Name", or None when unknown or ambiguous."""
    name = arg.lstrip("-/").split(":", 1)[0].lower()
    if not name:
        return None
    if name in _PS_ALIASES:
        return _PS_ALIASES[name]
    if name in _PS_PARAMS:
        return name
    hits = [p for p in _PS_PARAMS if p.startswith(name)]
    return hits[0] if len(hits) == 1 else None


def _reads_stdin(verb, args, params):
    """True when an interpreter takes its program from stdin.

    Each interpreter's options are walked the way its own parser does, up to the first operand or "--":
    sh family short clusters char by char (o/O take a value, c = inline program, s = stdin); python short clusters
    char by char (W/X take a value, c/m = inline program or module); PowerShell host parameters by alias or unique
    prefix (valued ones consume their value; -Command/-File take the program and "-" means stdin). An unknown or
    ambiguous PowerShell parameter fails closed (treated as stdin). The first operand after the options is a script
    file unless it is a stdin path."""
    if isinstance(params, dict):
        for k in ("command", "encodedcommand", "file"):
            if k in params:
                v = params.get(k)
                return isinstance(v, str) and v.strip() in _STDIN_OPERANDS
    i, n = 0, len(args)
    while i < n:
        a = args[i]
        if a == "--":
            i += 1
            break
        if verb in _PS_FAMILY:
            if not a.startswith(("-", "/")) or a in ("-", "/"):
                break
            p = _ps_param(a)
            if p is None:
                return True
            kind = _PS_PARAMS[p]
            if p == "noexit":
                return True  # stays interactive after the program and reads further input from stdin
            if kind == "program":
                inline = a.split(":", 1)[1] if ":" in a else (args[i + 1] if i + 1 < n else "")
                return p in ("command", "file") and inline.strip() in _STDIN_OPERANDS
            i += 1 if kind == "switch" or ":" in a else 2
            continue
        if not a.startswith(("-", "+")) or a in ("-", "+"):
            break
        if a.startswith("--"):
            name = a.split("=", 1)[0]
            known = _LONG_OPTS.get(verb, {})
            if name not in known:
                return True  # unknown long option: cannot tell where the program comes from, fail closed
            i += 2 if (known[name] and "=" not in a) else 1
            continue
        needed = 0  # following arguments this cluster consumes as option values
        for k, ch in enumerate(a[1:]):
            rest = a[k + 2:]
            if verb in _SH_FAMILY:
                if ch in _SH_SHORT_VALUED.get(verb, "oO"):
                    # each value letter takes the next unused argument; the rest of the cluster is still read
                    needed += 1
                    continue
                if ch == "c":
                    return False
                if ch == "s":
                    return True
            elif verb in _PY_FAMILY:
                if ch == "i":
                    return True  # interactive after the program: reads further code from stdin
                if ch in "WX":
                    needed = 0 if rest else 1
                    break
                if ch in "cm":
                    return False
        if i + needed >= n:
            return True  # option values run past the arguments: cannot tell the program source, fail closed
        i += 1 + needed
    return i >= n or args[i] in _STDIN_OPERANDS
'''

_V015_NS = {}
exec(compile(V015_SRC, "<rg_gate 0.1.5 _reads_stdin>", "exec"), _V015_NS)
_reads_stdin_v015 = _V015_NS["_reads_stdin"]

# ---------------------------------------------------------------- mutation targets (design 2.5.2)
# (table, key, entry): _SH_SHORT_VALUED / _INTERP_OPTS string entries are letters removed from that string;
# _INTERP_OPTS "--long" entries are removed from longValued; _LONG_OPTS entries are True values flipped to False.
MUTATION_TARGETS = (
    ("_SH_SHORT_VALUED", "sh", "o"), ("_SH_SHORT_VALUED", "bash", "o"), ("_SH_SHORT_VALUED", "bash", "O"),
    ("_SH_SHORT_VALUED", "dash", "o"), ("_SH_SHORT_VALUED", "zsh", "o"), ("_SH_SHORT_VALUED", "ksh", "o"),
    ("_SH_SHORT_VALUED", "ksh", "R"),
    ("_LONG_OPTS", "bash", "--rcfile"), ("_LONG_OPTS", "bash", "--init-file"), ("_LONG_OPTS", "zsh", "--emulate"),
    ("_LONG_OPTS", "python", "--check-hash-based-pycs"),
    ("_INTERP_OPTS", "python", "W"), ("_INTERP_OPTS", "python", "X"),
    ("_INTERP_OPTS", "node", "r"), ("_INTERP_OPTS", "node", "--require"), ("_INTERP_OPTS", "node", "--conditions"),
    ("_INTERP_OPTS", "ruby", "r"), ("_INTERP_OPTS", "ruby", "I"), ("_INTERP_OPTS", "ruby", "C"),
    ("_INTERP_OPTS", "perl", "M"), ("_INTERP_OPTS", "perl", "I"),
)
N_TARGETS = 21
_TABLES = ("_SH_SHORT_VALUED", "_LONG_OPTS", "_INTERP_OPTS")
# _INTERP_OPTS string fields searched for a letter, in this order
_LETTER_FIELDS = ("valued", "program", "programNext", "module", "stdin", "rest", "restDigits", "flags")

DIFF_NAMES = ("python", "python3", "python3.12", "py", "pypy3")
DIFF_SOURCES = [["-c", "x"], ["-m", "m"], ["script.py"], ["--foo"]]

# P6a program option forms (design 2.5.3); "P" is replaced by the program, "-cP" glues it to the cluster
INLINE_FORMS = {
    "python": [["-c", "P"], ["-cP"], ["-uc", "P"], ["-Bc", "P"], ["-uBc", "P"], ["-W", "ignore", "-c", "P"]],
    "node": [["-e", "P"], ["-p", "P"], ["-pe", "P"], ["--eval", "P"], ["--eval=P"], ["--print", "P"],
             ["-r", "m", "-e", "P"]],
    "perl": [["-e", "P"], ["-E", "P"], ["-le", "P"], ["-ne", "P"], ["-lne", "P"], ["-Mstrict", "-e", "P"],
             ["-w", "-e", "P"]],
    "ruby": [["-e", "P"], ["-ne", "P"], ["-rjson", "-e", "P"], ["-W0", "-e", "P"]],
}
INLINE_PROGS = {"python": "print(1)", "node": "console.log(1)", "perl": "print 1", "ruby": "puts 1"}
INLINE_TAILS = [[], ["arg"]]


def _mod(name):
    if HOOKS_DIR not in sys.path:
        sys.path.append(HOOKS_DIR)
    return importlib.import_module(name)


def _snapshot(gate):
    return json.dumps([getattr(gate, n, None) for n in _TABLES], sort_keys=True, default=repr)


def _identity(gate):
    return [id(getattr(gate, n, None)) for n in _TABLES]


# ---------------------------------------------------------------- opt_mutants

def _mutate(table, key, entry):
    """Mutated deep copy of table for one target, or None when the target is not in the table."""
    t = copy.deepcopy(table)  # keeps the _LONG_OPTS["python3"] alias to _LONG_OPTS["python"]
    row = t.get(key) if isinstance(t, dict) else None
    if row is None:
        return None
    if isinstance(row, str):  # _SH_SHORT_VALUED
        if entry not in row:
            return None
        t[key] = row.replace(entry, "")
        return t
    if entry.startswith("--") and isinstance(row.get(entry), bool):  # _LONG_OPTS
        if row[entry] is not True:
            return None
        row[entry] = False
        return t
    if entry.startswith("--"):  # _INTERP_OPTS longValued
        lv = row.get("longValued") or []
        if entry not in lv:
            return None
        row["longValued"] = [x for x in lv if x != entry]
        return t
    for field in _LETTER_FIELDS:
        v = row.get(field)
        if isinstance(v, str) and entry in v:
            row[field] = v.replace(entry, "")
            return t
    return None


def _mutant_inputs(table, key):
    """(fam, decide, inputs): the generated inputs of the family a target belongs to and the decision function name."""
    if table == "_INTERP_OPTS" or key == "python":
        fam = key
        seen, inputs = set(), []
        for _name, _verb, args in hooktest_interp.gen_stdin(fam):
            k = tuple(args)
            if k not in seen:
                seen.add(k)
                inputs.append((fam, args))
        return "interp", inputs
    inputs = [(verb, args) for _name, verb, args in hooktest_interp.gen_stdin("sh") if verb == key]
    return "stdin", inputs


def _decide(gate, how, head, args):
    if how == "interp":
        return gate._interp_source(head, args)
    return gate._reads_stdin(head, args, None)


def opt_mutants():
    """Option table mutation (design 2.5.2, AC-003-8); see the module docstring."""
    gate = _mod("rg_gate")
    before, ids = _snapshot(gate), _identity(gate)
    killed, survivors, absent, cache = 0, [], [], {}
    for table, key, entry in MUTATION_TARGETS:
        label = "%s:%s:%s" % (table, key, entry)
        orig = getattr(gate, table, None)
        mutant = _mutate(orig, key, entry) if isinstance(orig, dict) else None
        if mutant is None:
            absent.append(label)
            survivors.append(label)
            continue
        ck = (table == "_INTERP_OPTS" or key == "python", key)
        if ck not in cache:
            how, inputs = _mutant_inputs(table, key)
            cache[ck] = (how, inputs, [_decide(gate, how, h, a) for h, a in inputs])
        how, inputs, base = cache[ck]
        hit = False
        setattr(gate, table, mutant)
        try:
            for (h, a), want in zip(inputs, base):
                if _decide(gate, how, h, a) != want:
                    hit = True
                    break
        finally:
            setattr(gate, table, orig)
        if hit:
            killed += 1
        else:
            survivors.append(label)
    total = len(MUTATION_TARGETS)
    return {"total": total, "killed": killed, "survivors": survivors, "absent": absent,
            "consistent": total == N_TARGETS and not absent,
            "restored": _snapshot(gate) == before and _identity(gate) == ids}


# ---------------------------------------------------------------- stdin_diff

def _diff_inputs(n_random, seed):
    """Yield (name, args): the P5 python alphabet plus DIFF_SOURCES, 0..2 tokens x tails, then random draws."""
    tails = hooktest_interp.FAMILIES["python"]["tails"]
    for name in DIFF_NAMES:
        neutral, valued, stdin = hooktest_interp._alphabet("python", "py" if name == "py" else "python")
        tokens = neutral + valued + stdin + DIFF_SOURCES
        for k in range(3):
            for combo in itertools.product(tokens, repeat=k):
                for tail in tails:
                    yield name, [a for t in combo for a in t] + tail
    if n_random:
        draws = [x for x in hooktest_interp.gen_stdin("python", n_random=n_random, seed=seed)]
        for _name, verb, args in draws[-n_random:]:
            yield verb, args


def stdin_diff(n_random=2000, seed=0):
    """0.1.5 differential of the python stdin decision (design 2.5.2, D-19); see the module docstring."""
    gate = _mod("rg_gate")
    intact = hashlib.sha1(V015_SRC.encode("utf-8")).hexdigest() == V015_SHA1
    disagree, checked = [], 0
    for name, args in _diff_inputs(n_random, seed):
        live = gate._reads_stdin(name, args, None)
        oracle = _reads_stdin_v015("python", args, None)
        checked += 1
        if live != oracle and len(disagree) < LIST_CAP:
            disagree.append([name, args, live, oracle])
    return {"disagree": disagree, "checked": checked, "oracleIntact": intact}


# ---------------------------------------------------------------- P6a

def _form(form, prog):
    return [x.replace("P", prog) if x in ("P", "-cP", "--eval=P") else x for x in form]


def gen_inline(fam, prog, n_random=0, seed=0):
    """Yield (verb, args) P6 inputs of one family (see the module docstring)."""
    verb = hooktest_interp.FAMILIES[fam]["verbs"][0]
    neutral, valued, _stdin = hooktest_interp._alphabet(fam, verb)
    tokens = neutral + valued
    forms = [_form(f, prog) for f in INLINE_FORMS[fam]]
    for k in range(3):
        for combo in itertools.product(tokens, repeat=k):
            head = [a for t in combo for a in t]
            for form in forms:
                for tail in INLINE_TAILS:
                    yield verb, head + form + tail
    if n_random and tokens:
        rng = random.Random("%s:inline:%s" % (seed, fam))
        for _ in range(n_random):
            combo = [rng.choice(tokens) for _ in range(rng.choice((3, 4)))]
            yield verb, [a for t in combo for a in t] + rng.choice(forms) + rng.choice(INLINE_TAILS)


def inline_extract(n_random=2000, seed=0):
    """P6a inline program extraction property (design 2.5.3, AC-004-6); see the module docstring."""
    gate = _mod("rg_gate")
    misses, checked = [], 0
    for fam in INLINE_FORMS:
        prog = INLINE_PROGS[fam]
        for _verb, args in gen_inline(fam, prog, n_random=n_random // len(INLINE_FORMS), seed=seed):
            checked += 1
            if prog not in gate._interp_source(fam, args).get("progs", []) and len(misses) < LIST_CAP:
                misses.append([fam, args])
    return {"misses": misses, "checked": checked}
