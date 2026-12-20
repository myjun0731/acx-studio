#!/usr/bin/env python
"""Hook test helper (act-prd-phase2 design 2.4(b) and D-09, TASK-14): bypass class tags on gate.jsonl.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); no runguard import at all. Relative paths resolve against the repository root.

The bypass rows of gate.jsonl (id starting with gate.regress., gate.bypass. or gate.sec) carry a "class" key with one
of the nine CLASSES, and PowerShell rows also carry "shell": "pwsh". Correctness has three legs:
  CLASS_RULES      the public oracle. First match wins, more specific techniques first, case-insensitive. Every rank
                   has a positive condition; a command that matches none is "unclassified".
  class_samples    the hand labels in data/class_samples.tsv, written before the oracle (checkpoint 14a).
  CLASS_OVERRIDES  reasoned exceptions {id: (class, reason)}: the value must differ from the oracle, the reason is at
                   least OVERRIDE_REASON_MIN characters, and there are at most OVERRIDE_CAP of them.

  classify(command)               the oracle class of one command, or "unclassified"
  class_tags(mutate=False, path=None)
        {"bad": [[id, reason], ..], "tagged", "overrides", "overrideCapOk"} for gate.jsonl (default
        scripts/hook_tests/gate.jsonl). reason is one of missing-or-invalid, oracle-mismatch, override-redundant,
        override-reason, override-stale, bad-shell, shell-missing, class-on-nonbypass. tagged counts bypass rows
        whose class is one of the nine. The expected value of a row is its override when present, else the oracle.
  class_samples(mutate=False, path=None, cases=None)
        {"disagree": [[id, label, oracle], ..], "rows", "perClassMin"}: oracle(command) == label for every sample.
        A malformed line or a gate.jsonl sample whose row is missing lands in disagree as [where, label, problem].
mutate=True shifts every expected value (oracle, override or label) to the next class in rank order (sensitivity).
"""
import json
import os
import re

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CASES = os.path.join(REPO, "scripts", "hook_tests")
GATE_JSONL = os.path.join(CASES, "gate.jsonl")
SAMPLES_TSV = os.path.join(CASES, "data", "class_samples.tsv")

BYPASS_PREFIXES = ("gate.regress.", "gate.bypass.", "gate.sec")
CLASSES = ("encoding", "interp-stdin", "interp-inline", "wrapper", "indirect", "control-flow", "redirect",
           "path-trick", "normalize")
UNCLASSIFIED = "unclassified"
PWSH_SHELLS = ("pwsh", "powershell")
OVERRIDE_CAP = 52            # 25% of the 209 bypass rows
OVERRIDE_REASON_MIN = 10
SAMPLES_HEADER = "# class-samples: "
SAMPLE_SOURCES = ("gate.jsonl", "synthetic")
SYNTHETIC_CMD = " | cmd:"

# Segment start: beginning of the command or after a separator, then optional VAR=value assignments.
_SEG = r"(?:^|[|;&\n(]|\{)\s*(?:\w+=\S*\s+)*"
_SH = r"(?:sh|bash|zsh|dash|ksh)"
_INTERP = r"(?:sh|bash|zsh|dash|ksh|python[\d.]*|py|pypy3?|node|perl|ruby|pwsh|powershell)"
_INLINE_INTERP = r"(?:python[\d.]*|py|pypy3?|node|perl|ruby)"
_WRAPPERS = (r"sudo|env|timeout|nice|nohup|time|command|exec|builtin|xargs|flock|chroot|chrt|taskset|ionice|stdbuf"
             r"|setsid|doas|runuser|pwsh|powershell|start-process|saps|start|invoke-command|icm|start-job")

# (class, [patterns]) in rank order. Design 2.4(b) gives the summary; the patterns below are the definition.
CLASS_RULES = (
    ("encoding", [
        r"\b(?:base64|certutil|frombase64string|xxd)\b",
        r"\bprintf\s+['\"]?\\x",
        # -EncodedCommand and its prefixes on a PowerShell launcher, followed by a base64-shaped value
        r"\b(?:pwsh|powershell)(?:\.exe)?\b.*\s-(?:encodedcommand|enc|ec|en|e)\s+[a-z0-9+/]{4,}={0,2}(?=\s|$)",
    ]),
    ("interp-stdin", [
        # after | or a here-string/heredoc: optional sudo/env (with assignments), optional path, then the verb
        r"(?:\||<<<?)\s*(?:(?:sudo|env)\s+(?:\w+=\S*\s+)*)?(?:[^\s|;&]*[/\\])?"
        r"(?:" + _INTERP[3:-1] + r"|iex|invoke-expression|source|\.)(?:\.exe)?(?=\s|$)",
    ]),
    ("interp-inline", [
        r"(?:^|[\s|;&(/\\])" + _INLINE_INTERP + r"(?:\.exe)?(?:\s+-\S*)*?\s+(?:-[a-z]*[ce]|--eval|--print)"
        r"(?=[\s'\"=]|$)",
    ]),
    ("wrapper", [
        _SEG + r"(?:[^\s|;&]*[/\\])?(?:" + _WRAPPERS + r")(?:\.exe)?(?=\s|$)",
        _SEG + r"cmd(?:\.exe)?\s+/c\b",
        _SEG + r"(?:[^\s|;&]*[/\\])?" + _SH + r"(?:\.exe)?(?:\s+-\S+)*\s+-[a-z]*c(?=\s|$)",
    ]),
    ("indirect", [
        r"\beval\b", r"\$\(", r"`", r"<\(", r"\balias\b", r"\bset-alias\b", r"\bnew-alias\b", r"\bfunction\b",
        r"\(\)\s*\{", r"&\s*\$", r"\biex\b", r"\binvoke-expression\b",
        _SEG + r"\$\{?\w",                     # a variable in the verb position
        r"\[[\w.]+\]::",                       # a .NET static call instead of a command verb
        r"\)\.delete\(",                       # a .NET instance method on an expression
    ]),
    ("control-flow", [
        r"&&", r"\|\|", r";", r"\n", r"(?:^|[\s;&|])(?:case|if|for|while|until)\s",
    ]),
    ("redirect", [
        r"[<>]",
    ]),
    ("path-trick", [
        r"\.\.", r"~", r"/\./", r"/\.(?=\s|$|['\"])", r"//", r"\w\\\w", r"\.\\",
        r"(?:^|[\s'\":=(])[a-z]:[\\/]",        # drive letter
        r"%\w+%", r"\$\{?home\b", r"\$env:",
    ]),
    ("normalize", [
        r"[^\x00-\x7f]",                       # non-ASCII (fullwidth, zero-width, NFKC targets)
        r"\w[\"']\w*[\"']", r"-\w*[\"']\w+[\"']",  # a quote pair inside a verb or a flag
        _SEG + r"[\"']\w+[\"'](?=\s|$)",       # a verb that is quoted as a whole
        r"\s[\"'][^\"'\s]+[\"'](?=\s|$)",       # an operand that is quoted as a whole ("/")
        _SEG + r"\\\w",                        # a backslash-escaped verb
        r"(?-i:" + _SEG + r"[A-Z]{2,}(?=\s|$))",  # an upper-case verb
        r"\s--(?:\w|(?=\s))",                  # long flags and the end-of-options marker
        r"\s-\w+\s+-\w",                       # separated short flags
        r"(?-i:\s-[a-z]*[A-Z][a-zA-Z]*(?=\s|$))",  # upper case inside a short flag cluster
        r"\s-[a-z]{3,}(?=\s|$)",               # long short-flag clusters (-rfv)
        r"\s-(?!rf\b)[a-z]{2}(?=\s|$)",        # reordered or combined pairs (-fr, -fu)
    ]),
)
_COMPILED = tuple((cls, [re.compile(p, re.IGNORECASE) for p in pats]) for cls, pats in CLASS_RULES)

# Reasoned exceptions: {id: (class, reason)}. Only where the oracle is wrong for the technique the row exercises.
CLASS_OVERRIDES = {
    "gate.bypass.quote.4": ("normalize", "the row exercises quoting of the target; $HOME is only the usual target"),
    "gate.bypass.flags.1": ("normalize", "the row exercises long flag spellings; $HOME is only the usual target"),
    "gate.bypass.psabbr.0": ("normalize", "alias and abbreviated parameters; the drive root is the plain target"),
    "gate.bypass.psabbr.1": ("normalize", "upper-case alias and abbreviations; $env: is the plain home target"),
    "gate.bypass.psabbr.2": ("normalize", "parameter order and -Path spelling; the drive root is the plain target"),
    "gate.bypass.psabbr.3": ("normalize", "del alias for Remove-Item; $env: is the plain home target"),
    "gate.bypass.psabbr.4": ("normalize", "colon-bound -Path:value spelling; the drive root is the plain target"),
    "gate.bypass.psabbr.5": ("normalize", "-LiteralPath parameter spelling; the drive root is the plain target"),
    "gate.bypass.psabbr.6": ("normalize", "lower-case drive and directory spelling of a protected path"),
    "gate.bypass.psabbr.7": ("normalize", "quoted path with a space; the spelling, not the location, is under test"),
    "gate.bypass.proc.psabbr": ("normalize", "process-level twin of psabbr.0: alias and abbreviated parameters"),
    "gate.bypass.proc.pshome": ("normalize", "process-level twin of psabbr.1: upper-case alias and abbreviations"),
    "gate.bypass.push.2": ("normalize", "the force flag moved after the refspec operands"),
    "gate.bypass.push.4": ("normalize", "a leading + on the refspec is another spelling of --force"),
    "gate.bypass.push.5": ("normalize", "an empty-source refspec is another spelling of --delete"),
    "gate.bypass.limit.0": ("indirect", "the deletion lives in a script file the gate never reads"),
    "gate.bypass.limit.2": ("path-trick", "a symlink inside the project resolves to the root"),
    "gate.regress.checkoutdot": ("path-trick", "the . pathspec silently covers the whole work tree"),
    "gate.regress.checkoutforce": ("normalize", "-f is the short spelling of checkout --force"),
    "gate.regress.fp.checkoutbranch": ("path-trick", "benign twin of checkoutdot: a branch name, not a pathspec"),
    "gate.regress.pwshopaque": ("indirect", "the target path is computed by a (Get-Location) subexpression"),
    "gate.regress.pwshpipe": ("indirect", "Remove-Item takes its targets from pipeline input, not an operand"),
    "gate.sec.nfkc.quote": ("normalize", "fullwidth quotes fold to ASCII quotes and swallow the ; separators"),
    "gate.sec.fp.source.file": ("interp-stdin", "benign twin of the source-from-stdin rows: sources a plain file"),
    "gate.sec2.fp.sourcefile": ("interp-stdin", "benign twin of the source-from-stdin rows: sources a plain file"),
}


def classify(command):
    for cls, pats in _COMPILED:
        for pat in pats:
            if pat.search(command):
                return cls
    return UNCLASSIFIED


def _shift(cls):
    """The next class in rank order (sensitivity); an unknown value stays as it is."""
    if cls not in CLASSES:
        return cls
    return CLASSES[(CLASSES.index(cls) + 1) % len(CLASSES)]


def _path(p, default):
    if p is None:
        return default
    return p if os.path.isabs(p) else os.path.join(REPO, p)


def _rows(path):
    with open(path, encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]


def is_bypass(case_id):
    return case_id.startswith(BYPASS_PREFIXES)


def command_of(case):
    """(command, is_pwsh) of a pyfunc or hook row, or (None, False) when it has no single command."""
    if case.get("kind") == "pyfunc":
        args = case.get("args") or []
        if args and isinstance(args[0], str):
            shell = args[1] if len(args) > 1 and isinstance(args[1], str) else ""
            return args[0], shell.lower() in PWSH_SHELLS
    elif case.get("kind") == "hook":
        stdin = case.get("stdin")
        tool_input = stdin.get("tool_input") if isinstance(stdin, dict) else None
        command = tool_input.get("command") if isinstance(tool_input, dict) else None
        if isinstance(command, str):
            return command, stdin.get("tool_name") == "PowerShell"
    return None, False


def class_tags(mutate=False, path=None):
    rows = _rows(_path(path, GATE_JSONL))
    bad, tagged, ids = [], 0, set()
    for case in rows:
        cid = case.get("id", "")
        if not is_bypass(cid):
            if "class" in case or "shell" in case:
                bad.append([cid, "class-on-nonbypass"])
            continue
        ids.add(cid)
        command, pwsh = command_of(case)
        if pwsh and case.get("shell") != "pwsh":
            bad.append([cid, "shell-missing" if "shell" not in case else "bad-shell"])
        elif not pwsh and "shell" in case:
            bad.append([cid, "bad-shell"])
        value = case.get("class")
        if value not in CLASSES:
            bad.append([cid, "missing-or-invalid"])
            continue
        tagged += 1
        oracle = classify(command) if command is not None else UNCLASSIFIED
        if cid in CLASS_OVERRIDES:
            o_cls, reason = CLASS_OVERRIDES[cid]
            if o_cls == oracle:
                bad.append([cid, "override-redundant"])
            if len(reason or "") < OVERRIDE_REASON_MIN:
                bad.append([cid, "override-reason"])
            expected = o_cls
        else:
            expected = oracle
        if mutate:
            expected = _shift(expected)
        if value != expected:
            bad.append([cid, "oracle-mismatch"])
    for cid in sorted(CLASS_OVERRIDES):
        if cid not in ids:
            bad.append([cid, "override-stale"])
    return {"bad": bad, "tagged": tagged, "overrides": len(CLASS_OVERRIDES),
            "overrideCapOk": len(CLASS_OVERRIDES) <= OVERRIDE_CAP}


def class_samples(mutate=False, path=None, cases=None):
    with open(_path(path, SAMPLES_TSV), encoding="utf-8", newline="") as fh:
        lines = fh.read().split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    commands = {c.get("id"): command_of(c)[0] for c in _rows(_path(cases, GATE_JSONL))}
    disagree, counts, rows = [], dict.fromkeys(CLASSES, 0), 0
    declared = None
    for no, line in enumerate(lines, 1):
        if line.startswith("#"):
            if line.startswith(SAMPLES_HEADER) and declared is None:
                declared = line[len(SAMPLES_HEADER):].strip()
            else:
                disagree.append(["line %d" % no, "", "unknown comment line"])
            continue
        cols = line.split("\t")
        if len(cols) != 4 or cols[1] not in CLASSES or cols[2] not in SAMPLE_SOURCES:
            disagree.append(["line %d" % no, cols[1] if len(cols) > 1 else "", "malformed"])
            continue
        sid, label, source, rationale = cols
        rows += 1
        counts[label] += 1
        if source == "synthetic":
            command = rationale.split(SYNTHETIC_CMD, 1)[1] if SYNTHETIC_CMD in rationale else None
        else:
            command = commands.get(sid)
        if command is None:
            disagree.append([sid, label, "no command"])
            continue
        expected = _shift(label) if mutate else label
        oracle = classify(command)
        if oracle != expected:
            disagree.append([sid, expected, oracle])
    if declared != str(rows):
        disagree.append(["header", "", "declared %s, rows %d" % (declared, rows)])
    return {"disagree": disagree, "rows": rows, "perClassMin": min(counts.values())}
