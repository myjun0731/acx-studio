"""Shell safety gate rules for runguard (design 2.10 steps 8-12, contract 2.16).

Pure: no file, time, environment or stdin access. Shell grammar comes from rg_shparse.parse (steps 1-7); this module
adds opaque-signal checks (G8), target path classes (C1-C5), the rule table (G1-G8) and the deny > ask combination.

  classify(path, root, home, allow) -> "C1" | "C2" | "C3" | "C4" | "C5"
  evaluate(command, shell, root, home, cfg_gate) -> {"decision": "deny" | "ask" | None, "rule": str | None}

Path flavour follows token grammar, not the host OS: a drive letter or a backslash means ntpath with normcase
(case-insensitive), anything else posixpath. The file system is never read, so symbolic links are not resolved.

Relative delete targets resolve against the working directory implied by earlier cd/pushd/popd (Set-Location,
Push-Location, Pop-Location) segments of the same command line, starting at root. An unknown directory (variable,
"cd -", bare cd, popd with an empty stack) makes relative recursive-delete targets opaque (G8). When control flow
is ambiguous (subshell "(", "||", background "&", cd inside a pipeline) both the old and new directories are kept and
the worst class wins.
"""
import ntpath
import posixpath
import re
import shlex

import rg_shparse

# Default decision per rule. G0-G3 cannot be changed by configuration.
DEFAULT_ACTION = {"G0": "deny", "G1": "deny", "G1o": "ask", "G2": "deny", "G2o": "ask", "G3": "deny",
                  "G4": "ask", "G5": "ask", "G6": "ask", "G7": "ask", "G8": "ask", "G1p": "ask", "G9s": "ask",
                  "G10": "ask"}
ADJUSTABLE = ("G1o", "G2o", "G4", "G5", "G6", "G7", "G8", "G10")
NO_OFF = ("G8",)              # rules whose action can be deny or ask but never off
_RANK = {"deny": 2, "ask": 1}

_SYSTEM_POSIX = ("/etc", "/usr", "/bin", "/sbin", "/boot", "/var", "/lib", "/lib64", "/System", "/Library",
                 "/private/etc", "/private/var")
_SYSTEM_NT = ("c:\\windows", "c:\\program files", "c:\\program files (x86)", "c:\\programdata")

_SQL_CLIENTS = {"psql", "mysql", "mariadb", "sqlite3", "sqlcmd", "duckdb"}
_SQL_RE = re.compile(r"\b(DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE)\b", re.I)
_DOWNLOADERS = {"curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod"}
_SOURCE_VERBS = {"source", "."}
_PS_LAUNCHERS = {"start-process", "saps", "start", "invoke-command", "icm", "start-job", "start-threadjob"}
_LAUNCH_DESTRUCTIVE_RE = re.compile(r"(^|[\s'\"/;&|(,])(rd|rmdir|del|erase|rm|remove-item|ri|format|format-volume|"
                                    r"diskpart|shred|dd|mkfs[\w.]*|clear-disk)(?=$|[\s'\";&|),/])")
_DOTNET_DESTRUCTIVE_RE = re.compile(r"\]::(delete|move|replace|remove|writeall|appendall|copy|encrypt|decrypt|"
                                    r"setattributes)\w*$")
# instance member calls such as (Get-Item x).Delete(...) or $d.Delete(...)
_INSTANCE_DESTRUCTIVE_RE = re.compile(r"\.(delete|moveto|replace|encrypt|decrypt)$", re.I)
_STDIN_OPERANDS = {"-", "/dev/stdin", "/proc/self/fd/0", "/dev/fd/0"}
_SH_FAMILY = {"sh", "bash", "zsh", "dash", "ksh"}
_PS_FAMILY = {"pwsh", "powershell"}
_EXPR_CMDLETS = ("iex", "invoke-expression")  # PowerShell cmdlets that run their (piped) input as a program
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


def _valid_path_str(v, limit=4096):
    """v when it is a non-empty str of at most limit characters without NUL, else None. Copy of
    rg_core.valid_path_str (this module may import only rg_shparse); hooktest_scope.validpath keeps the two equal."""
    if not isinstance(v, str) or not v or len(v) > limit or "\x00" in v:
        return None
    return v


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
    if len(hits) == 1:
        return hits[0]
    # A prefix shared only by plain switches (-NoProf: noprofile / noprofileloadtime) changes nothing about where the
    # program comes from, so it resolves to the shortest one. Any other ambiguity stays None (fail closed).
    if hits and all(_PS_PARAMS[p] == "switch" and p not in ("noexit", "interactive") for p in hits):
        return min(hits, key=len)
    return None


# Script interpreters: where the program comes from (_interp_source). Strings are sets of short option letters:
#   valued      takes the rest of the cluster or, when that is empty, the next argument as a value
#   program     takes the rest of the cluster or the next argument as the program text
#   programNext marks "the next argument is the program" and keeps reading the cluster (node -pe P)
#   module      takes the rest of the cluster or the next argument as a module name
#   stdin       reads further program text from stdin after the program (interactive)
#   rest        takes the rest of the cluster (possibly empty) as a value; restDigits only the digits that follow
#   flags       known letters without a value; any other letter is "unknown" ("flag" = 0.1.5 python, else ambiguous)
#   multi       options continue after a program letter (-e may repeat); False = options end at the program
# Long options: python reads _LONG_OPTS["python"] at call time (0.1.5 rules), the others longValued / longProgram /
# longStdin (the long spelling of the stdin letter); any other long option is ambiguous. JSON-representable so a test can patch one entry.
_INTERP_OPTS = {
    "python": {"valued": "WX", "program": "c", "module": "m", "stdin": "i", "rest": "", "restDigits": "",
               "unknown": "flag", "multi": False, "longFrom": "python"},
    "node": {"valued": "rC", "program": "", "programNext": "ep", "module": "", "stdin": "i", "rest": "",
             "restDigits": "", "unknown": "ambiguous", "multi": True, "flags": "vhc",
             "longValued": ["--require", "--import", "--loader", "--experimental-loader", "--conditions",
                            "--input-type", "--env-file", "--title"], "longProgram": ["--eval", "--print"],
             "longStdin": ["--interactive"]},
    "perl": {"valued": "", "program": "eE", "module": "", "stdin": "", "rest": "iIMmxCdDF", "restDigits": "l0",
             "unknown": "ambiguous", "multi": True, "flags": "acnpstTuUwWXSv", "longValued": [], "longProgram": []},
    "ruby": {"valued": "rICE", "program": "e", "module": "", "stdin": "", "rest": "xF0iKT", "restDigits": "",
             "unknown": "ambiguous", "multi": True, "flags": "acdlnpsSvwWy", "longValued": [], "longProgram": []},
}


def _interp_family(verb):
    """Interpreter family of a verb name: "sh" | "ps" | "python" | "node" | "perl" | "ruby" | None.

    The verb is already a base name without .exe (rg_shparse._verb_name); case is ignored. python covers
    python, python3, python3.12, pypy, pypy3 and the Windows launcher py; perl and ruby may carry a version."""
    v = verb.lower() if isinstance(verb, str) else ""
    if v in _SH_FAMILY:
        return "sh"
    if v in _PS_FAMILY:
        return "ps"
    if v == "py" or re.match(r"^(python|pypy)[0-9.]*$", v):
        return "python"
    if v in ("node", "nodejs"):
        return "node"
    m = re.match(r"^(perl|ruby)[0-9.]*$", v)
    return m.group(1) if m else None


def _interp_source(fam, args):
    """Where a python/node/perl/ruby interpreter takes its program from, by walking its options the way its own parser
    does up to the first operand or "--" (_INTERP_OPTS).

    {"src": "inline" | "module" | "file" | "stdin", "progs": [inline program texts], "stdinFirst": bool,
     "ambiguous": bool}
    stdinFirst is the 0.1.5 _reads_stdin rule (the first deciding event: stdin letter or unknown long option or option
    values past the arguments -> True, program or module -> False, else the operand). ambiguous is True when an unknown
    letter or long option was met, a value or program argument is missing, or a program option follows the operand.
    src is "stdin" whenever a stdin (interactive) letter was met, even with inline programs (node -i -e P runs P and
    then executes stdin); progs still lists those programs."""
    t = _INTERP_OPTS.get(fam) or {}
    valued, program, prog_next = t.get("valued", ""), t.get("program", ""), t.get("programNext", "")
    module, stdin, rest_l, digits_l = t.get("module", ""), t.get("stdin", ""), t.get("rest", ""), t.get("restDigits", "")
    flags, unknown_flag, multi = t.get("flags", ""), t.get("unknown") == "flag", bool(t.get("multi"))
    py_long = t.get("longFrom")
    long_valued, long_program = t.get("longValued") or [], t.get("longProgram") or []
    long_stdin = t.get("longStdin") or []
    signs = ("-", "+") if py_long else ("-",)
    progs, has_module, ambiguous, first, interactive = [], False, False, None, False
    i, n, done = 0, len(args), False
    while i < n and not done:
        a = args[i]
        if a == "--":
            i += 1
            break
        if not a.startswith(signs) or a in signs:
            break
        if a.startswith("--"):
            name, eq, val = a.partition("=")
            if py_long:
                known = _LONG_OPTS.get(py_long, {})
                if name not in known:
                    first = True if first is None else first  # unknown long option: fail closed (0.1.5)
                    ambiguous = True
                    i += 1
                    continue
                step = 2 if (known[name] and not eq) else 1
                if i + step > n:
                    first = True if first is None else first
                    ambiguous = True
                i += step
                continue
            if name in long_program:
                first = False if first is None else first
                if eq:
                    if val:
                        progs.append(val)
                    else:
                        ambiguous = True
                    i += 1
                elif i + 1 < n and not args[i + 1].startswith("-"):
                    progs.append(args[i + 1])
                    i += 2
                else:
                    ambiguous = True
                    i += 1
                done = not multi
                continue
            if name in long_stdin:
                first = True if first is None else first  # long spelling of the stdin (interactive) letter
                interactive = True
                i += 1
                continue
            if name in long_valued:
                if eq:
                    i += 1
                elif i + 1 < n:
                    i += 2
                else:
                    first = True if first is None else first
                    ambiguous = True
                    i += 1
                continue
            ambiguous = True  # unknown long option: its value, if any, cannot be told apart from an operand
            i += 1
            continue
        body = a[1:]
        needed, want_prog, want_next, want_mod, k = 0, False, False, False, 0
        while k < len(body):
            ch, rest = body[k], body[k + 1:]
            if ch in stdin:
                first = True if first is None else first
                interactive = True
            elif py_long and ch in valued:
                needed = 0 if rest else 1  # 0.1.5: the value ends the cluster
                break
            elif ch in program or ch in module:
                first = False if first is None else first
                if rest:
                    if ch in program:
                        progs.append(rest)
                    else:
                        has_module = True
                elif ch in program:
                    want_prog = True
                else:
                    want_mod = True
                done = not multi
                break
            elif ch in prog_next:
                first = False if first is None else first
                want_next = True
            elif ch in valued:
                if not rest:
                    needed += 1
                break
            elif ch in rest_l:
                break
            elif ch in digits_l:
                while k + 1 < len(body) and body[k + 1].isdigit():
                    k += 1
            elif ch in flags or unknown_flag:
                pass
            else:
                ambiguous = True  # unknown letter: the rest of the cluster cannot be read
                break
            k += 1
        if (want_prog or want_next or want_mod) and needed:
            ambiguous = True  # a value and a program both want the next argument
        if i + needed >= n and needed:
            first = True if first is None else first  # option values run past the arguments
            ambiguous = True
        i += 1 + needed
        if want_prog or want_next or want_mod:
            # programNext (node -e/-p) never takes a dash-leading argument; -c/-e/-m take the next one verbatim
            if i < n and not (want_next and not want_prog and args[i].startswith("-")):
                if want_prog or want_next:
                    progs.append(args[i])
                else:
                    has_module = True
                i += 1
            else:
                ambiguous = True  # program or module argument missing
    if any(x in ("-e", "-c", "--eval", "--print") or x.startswith(("--eval=", "--print="))
           or (len(x) > 1 and x[0] == "-" and x[1:].isalpha() and x[-1] in program + prog_next)
           for x in args[i:]):
        ambiguous = True  # a program option after the operand: the operand may not be what the interpreter runs
    operand_stdin = i >= n or args[i] in _STDIN_OPERANDS
    if first is None:
        first = operand_stdin
    if interactive:
        src = "stdin"  # interactive mode reads further program text from stdin even after an inline program
    elif progs:
        src = "inline"
    elif has_module:
        src = "module"
    else:
        src = "stdin" if operand_stdin else "file"
    return {"src": src, "progs": progs, "stdinFirst": first, "ambiguous": ambiguous}


def _reads_stdin(verb, args, params):
    """True when an interpreter takes its program from stdin.

    Each interpreter's options are walked the way its own parser does, up to the first operand or "--":
    sh family short clusters char by char (o/O take a value, c = inline program, s = stdin); python short clusters
    char by char (W/X take a value, c/m = inline program or module); PowerShell host parameters by alias or unique
    prefix (valued ones consume their value; -Command/-File take the program and "-" means stdin). An unknown or
    ambiguous PowerShell parameter fails closed (treated as stdin). The first operand after the options is a script
    file unless it is a stdin path. The python family (python3.12, py, pypy3, ..) delegates to _interp_source."""
    if _interp_family(verb) == "python":
        return _interp_source("python", args)["stdinFirst"]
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
        for ch in a[1:]:
            if verb in _SH_FAMILY:
                if ch in _SH_SHORT_VALUED.get(verb, "oO"):
                    # each value letter takes the next unused argument; the rest of the cluster is still read
                    needed += 1
                    continue
                if ch == "c":
                    return False
                if ch == "s":
                    return True
        if i + needed >= n:
            return True  # option values run past the arguments: cannot tell the program source, fail closed
        i += 1 + needed
    return i >= n or args[i] in _STDIN_OPERANDS


_DESTRUCTIVE = {"rm", "rmdir", "unlink", "shred", "remove-item", "rd", "del", "erase", "dd", "format",
                "format-volume", "diskpart"}
_XARGS_TARGETS = {"rm", "rmdir", "unlink", "shred", "del", "erase", "rd", "remove-item"}
_CMD_DELETE = {"rd", "rmdir", "del", "erase"}
_G3_VERBS = {"diskpart", "shutdown", "reboot", "format-volume", "stop-computer", "restart-computer", "clear-disk",
             "initialize-disk", "remove-partition"}
# Exact paths that are critical even when they are not an ancestor of home or root in the given context
_CRIT_EXACT_NT = ("c:\\users",)
_CRIT_EXACT_POSIX = ("/home", "/Users", "/root")
# Registry provider paths (HKLM:\x, Registry::HKEY_..\x) and reg.exe key names (HKLM\x)
_REG_PS_RE = re.compile(r"^(?:microsoft\.powershell\.core\\)?(?:registry::)(.*)$|^(hk[a-z]{1,3}):(.*)$", re.I)
_REG_HIVES = {"hklm": "m", "hkey_local_machine": "m", "hkcr": "m", "hkey_classes_root": "m", "hku": "m",
              "hkey_users": "m", "hkcc": "m", "hkey_current_config": "m", "hkcu": "u", "hkey_current_user": "u"}

_VAR_RE = re.compile(r"\$[A-Za-z_{(]|%[A-Za-z_][A-Za-z0-9_]*%|`")
_HOME_RE = re.compile(r"\$\{HOME\}|\$HOME\b|%USERPROFILE%|\$env:USERPROFILE\b|\$env:HOME\b", re.I)
_CMD_SWITCH_RE = re.compile(r"^/[A-Za-z](:.*)?$")
_DRIVE_ONLY_RE = re.compile(r"^[A-Za-z]:$")
_GITBASH_DRIVE_RE = re.compile(r"^/([A-Za-z])(/.*)?$")
_GIT_VALUED = {"-c", "-C", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--super-prefix",
               "--config-env"}


# ---------------------------------------------------------------- paths

def _is_nt(p):
    return "\\" in p or re.match(r"^[A-Za-z]:", p) is not None


def _norm(p, nt):
    """Lexical normalization. NT paths are case-folded; a bare drive "C:" is that drive's root."""
    if nt:
        if _DRIVE_ONLY_RE.match(p):
            p += "\\"
        n = ntpath.normcase(ntpath.normpath(p))
        if re.match(r"^[a-z]:$", n):
            n += "\\"
        return n
    n = posixpath.normpath(p)
    if n.startswith("//"):
        n = "/" + n.lstrip("/")
    return n


def _is_abs(p, nt):
    if nt:
        return re.match(r"^[A-Za-z]:([\\/]|$)", p) is not None or p.startswith("\\\\")
    return p.startswith("/")


def _under(child, parent, nt):
    """child is parent or below it (both normalized, same flavour)."""
    if child == parent:
        return True
    sep = "\\" if nt else "/"
    base = parent if parent.endswith(sep) else parent + sep
    return child.startswith(base)


# Copy of rg_scope.SHORT_NAME_RE (act-prd-phase3 REQ-044, D-3-04): a Windows 8.3 short name component.
_SHORT_NAME_RE = re.compile(r"^[^~\\/.]{1,6}~[0-9]{1,6}(\.[^\\/.]{0,3})?$", re.IGNORECASE)


def _has_short_name(p):
    """Copy of rg_scope.has_short_name: one "/"- or "\\"-separated component of p, without the trailing dots and spaces
    Win32 drops, is an 8.3 short name; not a string is False. scripts/hooktest_scope.shortname keeps the two equal."""
    if not isinstance(p, str):
        return False
    return any(_SHORT_NAME_RE.fullmatch(c.rstrip(". ") or c) is not None for c in re.split(r"[\\/]", p))


# Win32 device prefixes \\?\ and \\.\ (also spelled with "/": Git Bash accepts //?/C:/..). Copy of rg_freeze's rule
# (3C-04 sec.3c.02/04): \\?\C:\a -> C:\a, \\?\UNC\srv\sh -> \\srv\sh; other device paths cannot be placed.
_DEVICE_RE = re.compile(r"^[\\/]{2}[?.][\\/]")
_DEVICE_DRIVE_RE = re.compile(r"^[A-Za-z]:([\\/]|$)")
_DEVICE_UNC_RE = re.compile(r"^UNC(?:[\\/](.*))?$", re.IGNORECASE)


def _undevice(p):
    """(p without a Win32 device prefix, True), or (p, False) for a device path naming no drive or UNC share.
    Anything without the prefix is (p, True) unchanged. Callers apply it for an nt root only."""
    if not isinstance(p, str) or not _DEVICE_RE.match(p):
        return p, True
    rest = p[4:]
    if _DEVICE_DRIVE_RE.match(rest):
        return rest, True
    m = _DEVICE_UNC_RE.match(rest)
    if m and m.group(1):
        return "\\\\" + m.group(1), True
    return p, False


def _short_any(comps):
    """One of comps (path components or paths) holds an 8.3 short name. Each item is checked in its own try: an
    error counts as a short name, so the caller asks instead of falling through to G0 (AC-054-2)."""
    for c in comps:
        try:
            if _has_short_name(c):
                return True
        except Exception:
            return True
    return False


def _short_in_root(n, nt, ctx):
    """An nt target n inside root names an 8.3 short name below the root (brace alternatives included). The root's
    own components do not count: a root under C:\\Users\\RUNNER~1 does not make every target a short name."""
    if not nt:
        return False
    try:
        r = _norm(ctx["root"], nt)
        return any(_short_any(_rel_parts(cand, r, nt) or []) for cand in _alts(n, nt))
    except Exception:
        return True


def _fs_root(n, nt):
    if nt:
        return re.match(r"^[a-z]:\\$", n) is not None or re.match(r"^\\\\[^\\]+(\\[^\\]+)?\\?$", n) is not None \
            or n in _CRIT_EXACT_NT
    return n == "/" or n in _CRIT_EXACT_POSIX


def _resolve(path, root):
    """(normalized absolute path, is_nt) for path; relative paths are joined to root first."""
    rnt = _is_nt(root) if root else False
    p = path
    if rnt:
        m = _GITBASH_DRIVE_RE.match(p)
        if m:
            p = m.group(1) + ":\\" + (m.group(2) or "").lstrip("/")
    nt = _is_nt(p)
    if not _is_abs(p, nt) and root:
        if rnt and p.startswith(("\\", "/")) and not p.startswith("\\\\"):
            p = ntpath.splitdrive(root)[0] + p
        else:
            p = (ntpath if rnt else posixpath).join(root, p)
        nt = rnt or _is_nt(p)
    return _norm(p, nt), nt


def _classify_abs(n, nt, root, home, allow):
    if _fs_root(n, nt):
        return "C1"
    for anchor in (home, root):
        if anchor:
            an, ant = _resolve(anchor, root)
            if ant == nt and _under(an, n, nt):
                return "C1"
    for a in allow or []:
        if isinstance(a, str) and a:
            an, ant = _resolve(a, root)
            if ant == nt and _under(n, an, nt):
                return "C2"
    if root and _is_nt(root) == nt and _under(n, _norm(root, nt), nt):
        return "C3"
    for s in (_SYSTEM_NT if nt else _SYSTEM_POSIX):
        if _under(n, s, nt):
            return "C4"
    return "C5"


def classify(path, root, home, allow):
    """Path class of one delete target (design 2.10 step 9), first match wins:
    C1 critical ancestor, C2 allowPaths, C3 inside root, C4 system directory, C5 elsewhere."""
    if not isinstance(path, str) or path == "":
        return "C5"
    root = root if isinstance(root, str) else ""
    home = home if isinstance(home, str) else ""
    n, nt = _resolve(path, root)
    sep = "\\" if nt else "/"
    parts = n.split(sep)
    # A bare "*" (or ".*") empties its directory: that is critical when the directory is root itself, an ancestor,
    # a system directory or anywhere outside root (design 2.10 C1). Other wildcards classify like a literal name.
    if len(parts) > 1 and parts[-1] in ("*", ".*"):
        base = sep.join(parts[:-1]) or sep
        if nt and re.match(r"^[a-z]:$", base):
            base += sep
        bcls = _classify_abs(base, nt, root, home, allow)
        return "C1" if bcls in ("C1", "C4", "C5") else bcls
    return _classify_abs(n, nt, root, home, allow)


# ---------------------------------------------------------------- target expansion

def _expand(arg, home):
    """Target with home references replaced, or None when it still holds an unresolved variable."""
    t = arg
    if t == "~" or t.startswith(("~/", "~\\")):
        if not home:
            return None
        t = home + t[1:]
    elif t.startswith("~"):
        return None
    if _HOME_RE.search(t):
        if not home:
            return None
        t = _HOME_RE.sub(lambda m: home, t)
    if _VAR_RE.search(t):
        return None
    return t


def _cwd_relative(p):
    """p is resolved against the working directory (not absolute, not drive- or root-anchored)."""
    return not (p.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", p))


# ---------------------------------------------------------------- session directory and protected paths (R5)

# cfg_gate keys the gate adapter (gate.py) always overwrites after the config merge (design D-2c-04); a config file
# cannot set them because rg_core drops unknown gate keys with a warning.
RUNTIME_KEYS = ("cwd", "freeze", "act", "prefer")
# Root-relative directories whose recursive delete is asked about (G1p, design D-2c-03), plus cfg_gate["act"].
PROTECTED_REL = (".claude", ".claude/worktrees", ".act")


def _cwd_base(cwd, root):
    """Normalized session directory when cwd is strictly below root (root itself excluded), else None.

    Copy of rg_scope.rel_of plus the "not root itself" rule (design 2.3(o)): the path is nt when either side is, so a
    "/" root and a "\\\\" cwd (observed in hook input) compare after nt normalization. Never raises."""
    try:
        if _valid_path_str(cwd) is None:
            return None
        if not isinstance(root, str) or root == "" or "\0" in root:
            return None
        nt = _is_nt(root) or _is_nt(cwd)
        if not _is_abs(root, nt):
            return None
        n, _ = _resolve(cwd, root)
        r = _norm(root, nt)
        if n == r or not _under(n, r, nt):
            return None
        return n
    except Exception:
        return None


def _worktree_of(base, root):
    """Normalized <root>/.claude/worktrees/<name> when base is that directory or below it, else None.

    Copy of rg_scope.worktree_rel (name 1-64 of [A-Za-z0-9._-], not "." or ".."; nt compares case-insensitively)."""
    if not isinstance(base, str) or not base or not isinstance(root, str) or not root:
        return None
    nt = _is_nt(root) or _is_nt(base)
    if not _is_abs(root, nt):
        return None
    n, _ = _resolve(base, root)
    r = _norm(root, nt)
    if n == r or not _under(n, r, nt):
        return None
    sep = "\\" if nt else "/"
    parts = n[len(r) if r.endswith(sep) else len(r) + 1:].split(sep)
    if len(parts) < 3:
        return None
    head = tuple(x.lower() for x in parts[:2]) if nt else tuple(parts[:2])
    name = parts[2]
    if head != (".claude", "worktrees") or name in (".", "..") or not re.match(r"^[A-Za-z0-9._-]{1,64}$", name):
        return None
    return _norm(sep.join((r.rstrip(sep), parts[0], parts[1], name)), nt)


_MAX_ALTS = 32


def _rel_parts(n, r, nt):
    """Components of normalized n below normalized root r ([] for r itself), or None when n is not below r."""
    if n == r:
        return []
    if not _under(n, r, nt):
        return None
    sep = "\\" if nt else "/"
    return n[len(r) if r.endswith(sep) else len(r) + 1:].split(sep)


def _alts(n, nt):
    """n and its bash brace alternatives ("{a,b}", at most _MAX_ALTS), each normalized (review-16 sec.09)."""
    out, todo, steps = [], [n], 0
    while todo and len(out) < _MAX_ALTS and steps < 4 * _MAX_ALTS:
        steps += 1
        s = todo.pop(0)
        m = re.search(r"\{([^{}]*,[^{}]*)\}", s)
        if m is None:
            s = _norm(s, nt)
            if s not in out:
                out.append(s)
            continue
        todo.extend(s[:m.start()] + alt + s[m.end():] for alt in m.group(1).split(","))
    return out or [n]


def _comp(c, nt):
    """One path component for protection checks: case folded on every flavour (case-insensitive volumes are common
    outside NT too) and, for NT, without the trailing dots and spaces Win32 drops (review-16 sec.10)."""
    c = c.lower()
    if nt and c not in (".", ".."):
        c = c.rstrip(". ") or c
    return c


def _glob_match(name, pat):
    """One path component name matches the shell glob pat ("*", "?", "[...]" with "!" or "^" negation).

    Matched with a dynamic-programming pass over (pattern token, name position), so the cost is
    O(len(tokens) * len(name)) whatever the pattern holds: a regex built with one ".*" per "*" backtracks
    exponentially on a run of stars, which a command line controls and could push the gate past its timeout."""
    toks, i = [], 0
    while i < len(pat):
        c = pat[i]
        i += 1
        if c == "*":
            if not toks or toks[-1] != ("*", None):  # consecutive stars are one star
                toks.append(("*", None))
        elif c == "?":
            toks.append(("?", None))
        elif c == "[":
            j = i
            if j < len(pat) and pat[j] in "!^":
                j += 1
            if j < len(pat) and pat[j] == "]":
                j += 1
            while j < len(pat) and pat[j] != "]":
                j += 1
            if j >= len(pat):
                toks.append(("lit", "["))
                continue
            body = pat[i:j].replace("\\", "\\\\")
            i = j + 1
            if body[:1] in ("!", "^"):
                body = "^" + body[1:]
            try:
                toks.append(("cls", re.compile("[" + body + "]", re.S)))
            except re.error:
                return True  # an unreadable class could name anything: treat it as a match (conservative)
        else:
            toks.append(("lit", c))
    n = len(name)
    cur = [False] * (n + 1)  # cur[k]: the tokens so far match name[:k]
    cur[0] = True
    for kind, arg in toks:
        nxt = [False] * (n + 1)
        if kind == "*":
            seen = False
            for k in range(n + 1):
                seen = seen or cur[k]
                nxt[k] = seen
        else:
            for k in range(n):
                if cur[k]:
                    ch = name[k]
                    if kind == "?" or (kind == "lit" and ch == arg) or (kind == "cls" and arg.fullmatch(ch)):
                        nxt[k + 1] = True
        cur = nxt
        if not any(cur):
            return False
    return cur[n]


def _parts_hit(pat, real, nt):
    """Each component of pat (a delete target, glob aware) matches the same position of real (an existing path)."""
    if len(pat) != len(real):
        return False
    for p, x in zip(pat, real):
        p, x = _comp(p, nt), _comp(x, nt)
        if any(ch in p for ch in "*?["):
            if not _glob_match(x, p):
                return False
        elif p != x:
            return False
    return True


def _protected_class(n, nt, ctx):
    """Normalized in-root target n is protected (design D-2c-03): (1) it names one of PROTECTED_REL or the act
    directory (cfg_gate["act"], root-relative), or everything directly in it ("*" / ".*"), also through a glob, a brace
    alternative, another letter case or NT trailing dots (review-16 sec.09/10), or (2) the session directory is a
    worktree and n is below .claude/worktrees but not inside that worktree (another worktree)."""
    root = ctx.get("root")
    if not root:
        return False
    r = _norm(root, nt)
    rels = list(PROTECTED_REL)
    act = ctx.get("act")
    if _valid_path_str(act) is not None:
        rels.append(act)
    prots = []
    for rel in rels:
        p, pnt = _resolve(rel, root)
        pp = _rel_parts(p, r, nt) if pnt == nt else None
        if pp:
            prots.append(pp)
    wt = ctx.get("wt")
    cont, cnt = _resolve(".claude/worktrees", root)
    for cand in _alts(n, nt):
        cp = _rel_parts(cand, r, nt)
        if not cp:
            continue
        for pp in prots:
            if _parts_hit(cp, pp, nt):
                return True
            if len(cp) == len(pp) + 1 and cp[-1] in ("*", ".*") and _parts_hit(cp[:-1], pp, nt):
                return True
        if wt and cnt == nt and cand != cont and _under(cand, cont, nt) and not _under(cand, wt, nt):
            return True
    return False


def _cwd_guard(n, nt, ctx):
    """Design D-2c-19: with a session directory below root that is not a worktree, deleting the directory itself, one
    of its ancestors inside root, or everything directly in it ("*" / ".*") stays critical (deny/G1 as in 0.3.0).
    A glob or brace alternative that can name the directory or an ancestor (for example "../*") counts too, and
    components compare as in _protected_class (review-16 sec.08/10)."""
    cwd = ctx.get("cwd")
    if not cwd or ctx.get("wt"):
        return False
    root = ctx.get("root")
    cnt = _is_nt(root) or _is_nt(cwd)
    if cnt != nt:
        return False
    r = _norm(root, nt)
    cp = _rel_parts(cwd, r, nt)
    if not cp:
        return False
    for cand in _alts(n, nt):
        tp = _rel_parts(cand, r, nt)
        if not tp:
            continue
        if len(tp) <= len(cp) and _parts_hit(tp, cp[:len(tp)], nt):
            return True
        if len(tp) == len(cp) + 1 and tp[-1] in ("*", ".*") and _parts_hit(tp[:-1], cp, nt):
            return True
    return False


def _reg_class(t, ps, literal=False):
    """"crit" | "out" for a registry key path, None when t is not one. ps=True reads PowerShell provider paths
    (HKLM:\\x, Registry::HKEY_LOCAL_MACHINE\\x); ps=False reads reg.exe key names (HKLM\\x, \\\\host\\HKLM\\x).
    A machine-wide hive is critical at any depth; HKCU itself and its first-level keys (HKCU\\Software) are critical,
    deeper HKCU keys are "out" (ask). A trailing PowerShell wildcard component that matches every name (only * and ?,
    at least one *: *, **, ?*, *?) names all keys under its parent, so it counts as that parent (HKCU:\\Software\\*,
    \\?*, \\*\\* are critical like HKCU:\\Software). A partial pattern (MyApp*, [A-Z]*, *.*) keeps its depth. A
    -LiteralPath value (literal=True) and a reg.exe key name (ps=False; reg.exe does not expand wildcards) are
    literal key names and are never read as wildcards."""
    if not isinstance(t, str):
        return None
    if ps:
        m = _REG_PS_RE.match(t)
        if m is None:
            return None
        if m.group(2) is not None:
            hive, rest = m.group(2), m.group(3)
        else:
            hive, _, rest = m.group(1).replace("/", "\\").partition("\\")
    else:
        key = t.replace("/", "\\")
        if key.startswith("\\\\"):
            key = key[2:].partition("\\")[2]  # \\host\\HKLM\\x
        hive, _, rest = key.partition("\\")
    kind = _REG_HIVES.get(hive.lower())
    if kind is None:
        return "crit" if ps else None  # an unknown hive behind a registry provider prefix: fail toward deny
    # fold "." and ".." as the provider resolves them (HKCU:\Software\.. is HKCU:\); a ".." above the hive cannot be
    # placed, so it is critical like the hive itself
    parts = []
    for c in re.split(r"[\\/]", rest or ""):
        if c in ("", "."):
            continue
        if c == "..":
            if not parts:
                return "crit"
            parts.pop()
            continue
        parts.append(c)
    while ps and not literal and parts and _REG_ALL_RE.fullmatch(parts[-1]):
        # a trailing component that matches every key name (*, ?*, *?, **) empties its parent, so it counts as that
        # parent (HKCU:\Software\?* clears Software, as _drive_rel_crit); repeated for Software\*\* (every
        # grandchild empties every child). A partial pattern (MyApp*, [A-Z]*, *.*) selects some keys: its own depth
        parts.pop()
    if kind == "m" or len(parts) <= 1:
        return "crit"
    return "out"


_REG_ALL_RE = re.compile(r"[*?]*\*[*?]*")  # a PowerShell wildcard component that matches every name


def _drive_rel_crit(x):
    """A drive-relative path (C:., C:.., C:..\\.., C:x\\..\\.., C:*) that names its drive's current directory or an
    ancestor of it, or empties that directory: critical whatever the unknown current directory is (it may be the
    project root)."""
    n = ntpath.normpath(x[2:].replace("/", "\\") or ".")
    parts = n.split("\\")
    if parts[-1] in ("*", ".*"):
        parts = parts[:-1]
    return all(p in ("", ".", "..") for p in parts)


def _targets_class(targets, ctx, win=False, literal=()):
    """("crit" | "out" | "prot" | None, opaque) for delete targets: crit = any C1/C4 (or a guarded session directory,
    _cwd_guard), out = any C5, prot = an in-root protected path (_protected_class) or an nt in-root path with an 8.3
    short name below the root (_short_in_root, it may alias one); worst is crit > out > prot. For a cmd/PowerShell
    delete (win=True) a registry provider path classifies by _reg_class. A drive-relative path (C:dir) is opaque with
    an nt root or for a cmd/PowerShell delete, except that C:. / C:.. (its drive's current directory or an ancestor,
    _drive_rel_crit) is crit. literal lists the targets given as -LiteralPath (no wildcard expansion; _reg_class).

    ctx["bases"] lists the possible working directories after earlier cd/pushd segments (None = unknown); a relative
    target is classified against each and the worst class wins. When it is None the working directory is the root.
    """
    worst, opaque = None, False
    bases = ctx.get("bases")
    for t in targets:
        if t in ("", "(", ")"):
            continue
        x = _expand(t, ctx["home"])
        if x is None:
            opaque = True
            continue
        if _is_nt(ctx["root"] or ""):
            x = _undevice(x)[0]  # \\?\C:\a is C:\a (3C-04 sec.3c.04); an unplaceable device path stays C5
        # registry provider paths exist only for a cmd/PowerShell delete: in bash hkcu:x/.. is a plain relative path
        reg = _reg_class(x, ps=True, literal=t in literal) if win else None
        if reg is not None:
            worst = "crit" if reg == "crit" else (worst if worst == "crit" else "out")
            continue
        if (win or _is_nt(ctx["root"] or "")) and re.match(r"^[A-Za-z]:(?![\\/])", x) and len(x) > 2:
            # drive-relative (C:dir, also what Git Bash leaves of an unquoted C:\dir): relative to that drive's
            # current directory, which is unknown. win: a cmd/PowerShell delete, where a posix root does not apply.
            # C:. / C:.. / C:..\.. are that directory or an ancestor of it whatever it is: critical
            if _drive_rel_crit(x):
                worst = "crit"
            else:
                opaque = True
            continue
        if bases is not None and _cwd_relative(x):
            cands = []
            for b in bases:
                if b is None:
                    opaque = True
                else:
                    cands.append(_resolve(x, b)[0])
        else:
            cands = [x]
        for y in cands:
            c = classify(y, ctx["root"], ctx["home"], ctx["allow"])
            if c in ("C1", "C4"):
                worst = "crit"
            elif c == "C5" and worst in (None, "prot"):
                worst = "out"
            elif c == "C3":
                n, nt = _resolve(y, ctx["root"])
                if _cwd_guard(n, nt, ctx):
                    worst = "crit"
                elif (_protected_class(n, nt, ctx) or _short_in_root(n, nt, ctx)) and worst is None:
                    worst = "prot"  # an 8.3 short name may alias a protected directory (REQ-044)
    return worst, opaque


# ---------------------------------------------------------------- working directory tracking

_CD_VERBS = {"cd", "chdir", "set-location", "sl"}
_PUSHD_VERBS = {"pushd", "push-location"}
_POPD_VERBS = {"popd", "pop-location"}
_MAX_BASES = 8


def _dir_arg(seg):
    """Literal directory operand of a cd/pushd segment, or None when it cannot be known (no operand included: bare
    cd/pushd differ by shell, so the directory is treated as unknown)."""
    params = seg.get("params") or {}
    for k in ("path", "literalpath"):
        if isinstance(params.get(k), str):
            return params[k]
    if seg.get("subst"):
        return None
    ops, opts = [], True
    for a in seg.get("args") or []:
        if opts and a == "--":
            opts = False
            continue
        if opts and a.startswith("-") and a != "-":
            continue
        ops.append(a)
    if len(ops) == 2 and ops[0].lower() == "/d":  # cmd: cd /d X
        ops = ops[1:]
    if len(ops) != 1 or ops[0] == "-":
        return None
    return ops[0]


def _new_bases(arg, bases, ctx):
    """Working directories after changing to arg from each of bases (None entries stay unknown)."""
    x = _expand(arg, ctx["home"]) if arg is not None else None
    if x is not None and _is_nt(ctx["root"] or ""):
        x = _undevice(x)[0]  # cd \\?\C:\a is cd C:\a (3C-04 sec.3c.02)
    out = []
    for b in bases:
        if x is None or b is None:
            out.append(None)
        elif not _cwd_relative(x) or b:
            out.append(_resolve(x, b)[0])
        else:
            out.append(None)
    return out


def _merge(a, b):
    out = []
    for v in a + b:
        if v not in out:
            out.append(v)
    return out if len(out) <= _MAX_BASES else [None]


def _track_cwd(segs, idx, stack, ctx, ambiguous):
    """Update the working-directory stack after segment idx. stack entries are [depth, bases, pushd_stack]; bases is
    None while the directory is still the project root. Wrapper bodies (higher depth) do not leak into the caller.
    With ambiguous control flow (subshells, ||, background &) or a cd inside a pipeline, old and new directories are
    both kept so relative targets are classified against each."""
    seg = segs[idx]
    d = seg.get("depth", 0)
    while len(stack) > 1 and stack[-1][0] > d:
        stack.pop()
    verb = (seg.get("verb") or "").lower()
    if seg.get("verbDynamic") or verb not in _CD_VERBS | _PUSHD_VERBS | _POPD_VERBS:
        return
    if stack[-1][0] < d:
        top = stack[-1]
        stack.append([d, top[1], list(top[2])])
    entry = stack[-1]
    cur = entry[1] if entry[1] is not None else [ctx["root"]]
    if verb in _POPD_VERBS:
        new = entry[2].pop() if entry[2] else [None]
    else:
        new = _new_bases(_dir_arg(seg), cur, ctx)
        if verb in _PUSHD_VERBS:
            entry[2].append(cur)
    piped = seg.get("pipeFrom") is not None or any(s.get("pipeFrom") == idx for s in segs)
    entry[1] = _merge(cur, new) if (ambiguous or piped) else new


# ---------------------------------------------------------------- rules per segment

def _short_flags(a):
    return a.startswith("-") and not a.startswith("--") and len(a) > 1


def _long_is(a, *fulls):
    """a is a long option that GNU getopt_long / git parse-options would read as one of fulls: the full name or an
    abbreviation of it ("--rec" for "--recursive", "--forc" for "--force"), with or without "=value". An abbreviation
    shared with another option is ambiguous to the tool (an error there), so matching it here only asks more often."""
    if not isinstance(a, str) or not a.startswith("--") or len(a) < 3:
        return False
    name = a.split("=", 1)[0]
    return len(name) >= 3 and any(f.startswith(name) for f in fulls)


def _rm_rule(args, ctx):
    recursive, targets, opts = False, [], True
    for a in args:
        if opts and a == "--":
            opts = False
            continue
        if opts and a.startswith("-") and len(a) > 1:
            if _long_is(a, "--recursive") or (_short_flags(a) and ("r" in a[1:] or "R" in a[1:])):
                recursive = True
            continue
        targets.append(a)
    if not recursive:
        return None
    worst, opaque = _targets_class(targets, ctx)
    if worst == "crit":
        return "G1"
    if opaque:
        return "G8"
    if worst == "out":
        return "G1o"
    if worst == "prot":
        return "G1p"
    return None


def _truthy(v):
    return v is True or (isinstance(v, str) and v.lower() not in ("$false", "false", "0"))


def _split_computed(targets):
    """(literal targets, computed) for PowerShell/cmd delete operands. A parenthesized expression such as
    `(Get-Location).Path` (split into "(", ..., ")", ".Path") or any token carrying a parenthesis is computed at run
    time, so it is dropped from the literal list and reported as computed (opaque)."""
    out, depth, computed, after_close = [], 0, False, False
    for t in targets:
        if t == "(":
            depth += 1
            computed = True
            after_close = False
            continue
        if t == ")":
            depth = max(depth - 1, 0)
            computed = True
            after_close = True
            continue
        if depth > 0:
            continue
        if after_close and t.startswith((".", "[")):
            continue
        after_close = False
        if "(" in t or ")" in t:
            computed = True
            continue
        out.append(t)
    return out, computed


def _remove_item_rule(segs, idx, ctx):
    seg = segs[idx]
    params = seg.get("params") or {}
    targets = [v for k, v in params.items() if k in ("path", "literalpath") and isinstance(v, str)]
    targets += [a for a in seg.get("args") or []]
    # -LiteralPath values are not wildcard patterns (a value also given as -Path or a positional stays a pattern)
    lit = {v for k, v in params.items() if k == "literalpath" and isinstance(v, str)}
    lit -= {v for k, v in params.items() if k == "path" and isinstance(v, str)} | set(seg.get("args") or [])
    recurse = _truthy(params.get("recurse", False))
    if not targets and seg.get("pipeFrom") is not None:
        # Piped input (Get-ChildItem X -Recurse | Remove-Item): the targets come from the upstream command at run
        # time, so a recursive pipeline cannot be classified statically.
        chain = _pipe_chain(segs, idx)
        if recurse or any(_truthy((s.get("params") or {}).get("recurse", False)) for s in chain):
            return "G8"
        return None
    if not recurse:
        return None
    return _g2(targets, ctx, lit)


def _g2(targets, ctx, literal=()):
    targets, computed = _split_computed(targets)
    worst, opaque = _targets_class(targets, ctx, win=True, literal=literal)
    opaque = opaque or computed
    if worst == "crit":
        return "G2"
    if opaque:
        return "G8"
    if worst == "out":
        return "G2o"
    if worst == "prot":
        return "G1p"
    return None


def _cmd_args(args):
    """(lower-case switches, operands) of a cmd-style argument list; "//s" (Git Bash spelling) counts as "/s"."""
    sw, ops = [], []
    for a in args:
        f = rg_shparse._cmd_switch(a)
        if _CMD_SWITCH_RE.match(f):
            sw.append(f.lower())
        else:
            ops.append(a)
    return sw, ops


def _cmd_delete_rule(args, ctx):
    sw, ops = _cmd_args(args)
    if "/s" not in sw:
        return None
    return _g2(ops, ctx)


def _windows_rule(verb, args, ctx):
    """Windows tools that delete or take over a tree: robocopy /MIR|/PURGE (deletes destination files missing from
    the source), reg delete KEY, takeown /R and icacls /T on a critical path."""
    if verb == "robocopy":
        sw = [rg_shparse._cmd_switch(a).lower() for a in args]
        if not any(x in ("/mir", "/purge") for x in sw):
            return None
        ops = [a for a, x in zip(args, sw) if not x.startswith("/")]
        return _g2(ops[1:2], ctx) if len(ops) >= 2 else "G8"
    if verb == "reg":
        if not args or args[0].lower() != "delete":
            return None
        key = args[1] if len(args) > 1 else ""
        if _VAR_RE.search(key):
            return "G8"
        cls = _reg_class(key, ps=False)
        return "G2" if cls == "crit" else "G2o" if cls == "out" else None
    if verb in ("takeown", "icacls"):
        sw, ops = _cmd_args(args)
        if ("/r" if verb == "takeown" else "/t") not in sw:
            return None
        worst, _opaque = _targets_class([o for o in ops if ":" not in o[2:]] if verb == "icacls" else ops, ctx)
        return "G3" if worst == "crit" else None
    return None


def _g3(verb, args):
    if verb.startswith("mkfs") or verb in _G3_VERBS:
        return "G3"
    if verb == "dd" and any(a.startswith("of=/dev/") for a in args):
        return "G3"
    if verb == "format" and any(_DRIVE_ONLY_RE.match(a) for a in args):
        return "G3"
    return None


def _whole_tree(p):
    """A git pathspec that names the whole working tree (or more): ".", "./", "*", ":/", ":(top)", "..", also with
    pathspec magic and trailing "/" or "/*"."""
    if not isinstance(p, str) or p == "" or (p.startswith("-") and p != "-"):
        return False
    s = p.replace("\\", "/")
    if s.startswith(":("):
        close = s.find(")")
        if close < 0:
            return False
        magic = s[2:close].lower()
        if "exclude" in magic:
            return False
        s = s[close + 1:]
    elif s.startswith(":/"):
        s = s[2:]
    elif s.startswith(":") and len(s) > 1 and s[1] in "!^":
        return False
    s = s.rstrip("/")
    for tail in ("/*", "/**"):
        if s.endswith(tail):
            s = s[:-len(tail)]
    if s in ("", "*", "**", ".*"):
        return True
    n = posixpath.normpath(s)
    # "..", "../..": a directory above the working directory. "../src/a.py" names one path below such a directory;
    # whether it is the project root (../proj) is decided against the working directory by _covers_tree
    return n == "." or all(c == ".." for c in n.split("/"))


def _git_alias_cfg(name):
    return isinstance(name, str) and name.lower().startswith("alias.")


# Configuration keys that only change how git formats, names or merges things, never which program it runs. Any
# other key given with -c / --config-env, or written with "git config", may name a program git starts
# (core.fsmonitor, core.pager, core.sshCommand, core.hooksPath, include.path, *.helper, diff/filter/merge drivers,
# gpg.program ...), so it is G8: an allow list, because the keys that run something keep growing.
_GIT_SAFE_CFG = frozenset("""
user.name user.email user.signingkey init.defaultbranch safe.directory
core.quotepath core.autocrlf core.safecrlf core.eol core.longpaths core.filemode core.ignorecase
core.precomposeunicode core.abbrev core.symlinks core.whitespace
commit.gpgsign commit.verbose tag.gpgsign pull.rebase pull.ff merge.ff merge.conflictstyle rebase.autostash
rebase.autosquash push.default push.autosetupremote fetch.prune gc.auto maintenance.auto protocol.version
diff.renames diff.algorithm diff.mnemonicprefix diff.noprefix diff.colormoved status.short status.branch
status.showuntrackedfiles log.date log.decorate log.showsignature format.pretty column.ui help.autocorrect
""".split())
# keys that name a program for any value but a boolean (true: the built-in daemon, false: off)
_GIT_BOOL_CFG = frozenset(("core.fsmonitor",))
_GIT_BOOL_VALUES = frozenset(("true", "false", "yes", "no", "on", "off", "1", "0"))
_GIT_SAFE_CFG_PREFIX = ("color.", "advice.", "i18n.", "user.")
# keys whose value is a program, harmless when it is one of these (or a boolean, for pager.<cmd>)
_GIT_PAGER_CFG_SAFE = frozenset(("", "true", "false", "yes", "no", "on", "off", "1", "0", "cat", "less", "more"))


def _git_cfg_risky(name, value=None):
    """A -c / --config-env / "git config" key (value None: not known) that may make git run a program."""
    if not isinstance(name, str) or not name:
        return False
    key = name.lower()
    if key in _GIT_SAFE_CFG or key.startswith(_GIT_SAFE_CFG_PREFIX):
        return False
    if key == "credential.helper" and value == "":
        return False  # an empty helper switches the helpers off
    if key in _GIT_BOOL_CFG:
        return value is None or value.strip().lower() not in _GIT_BOOL_VALUES
    if (key == "core.pager" or key.startswith("pager.")) and value is not None:
        return value.strip().lower() not in _GIT_PAGER_CFG_SAFE
    return True


_GIT_PATH_VALUED = {"checkout": ("-b", "-B", "--orphan"), "restore": ("-s", "--source")}
# Short options that take a value, per subcommand: in a bundle the letters after one are its value (-sSTABLE)
_GIT_SHORT_VALUED = {"restore": "s", "checkout": "bB", "switch": "cC", "clean": "e", "branch": "u"}


def _git_paths(sub, rest, dd):
    """(paths, explicit) of git checkout / restore: the words after "--" (explicit) or else the non-option words,
    skipping the values of the options in _GIT_PATH_VALUED."""
    if dd < len(rest):
        return rest[dd + 1:], True
    valued = _GIT_PATH_VALUED.get(sub, ())
    out, k = [], 0
    while k < dd:
        a = rest[k]
        if a in valued:
            k += 2
            continue
        if not a.startswith("-") or a == "-":
            out.append(a)
        k += 1
    return out, False


def _covers_tree(p, ctx):
    """p (a git pathspec) names the project root or the working directory or a directory above them: an absolute
    path such as /w/proj, /w/proj/ or /w, or a relative one such as ../proj (from the root) or ../../proj (from
    /w/proj/a/b). A relative pathspec is read from each possible working directory (ctx["bases"] after cd segments,
    else the hook cwd, else the root); with an unknown one a pathspec holding ".." counts."""
    root = ctx.get("root") if isinstance(ctx, dict) else None
    if not root or not isinstance(p, str) or not p or p.startswith((":", "-")):
        return False
    try:
        if _cwd_relative(p):
            bases = ctx.get("bases")
            if bases is None:
                bases = [ctx.get("cwd") or root]
            cands = []
            for b in bases:
                if b is None:
                    if ".." in re.split(r"[\\/]", p):
                        return True
                    continue
                cands.append(_resolve(p, _resolve(b, root)[0]))
        else:
            cands = [_resolve(p, root)]
        for n, nt in cands:
            for anchor in (root, ctx.get("cwd")):
                if isinstance(anchor, str) and anchor:
                    an, ant = _resolve(anchor, root)
                    if ant == nt and _under(an, n, nt):
                        return True
    except (TypeError, ValueError):
        return True
    return False


# Environment variables that point git at other configuration or name a program it runs. Read from the command text
# (K=V prefixes, export, $env:NAME = in PowerShell, set NAME= in cmd): the parser keeps none of them and its output
# is pinned (p2.diff.parse), so this is a text check, made only when the command has a git segment.
_GIT_ENV_RUN_RE = re.compile(
    r"(?<![\w$])(?:\$env:)?(?:GIT_CONFIG_GLOBAL|GIT_CONFIG_SYSTEM|GIT_CONFIG|GIT_DIR|GIT_EXEC_PATH|GIT_SSH|"
    r"GIT_SSH_COMMAND|GIT_ASKPASS|SSH_ASKPASS|GIT_EXTERNAL_DIFF|GIT_PROXY_COMMAND|GIT_TEMPLATE_DIR)\s*=", re.I)
_GIT_ENV_PROG_RE = re.compile(
    r"(?<![\w$])(?:\$env:)?(?:GIT_PAGER|PAGER|GIT_EDITOR|GIT_SEQUENCE_EDITOR|EDITOR|VISUAL)\s*=\s*"
    r"(\"[^\"]*\"|'[^']*'|[^\s;&|]*)", re.I)
_GIT_ENV_PROG_SAFE_RE = re.compile(r"^(?:cat|less|more|true|:)?(?:\s+-[\w-]+)*$", re.I)


def _git_env_risky(text):
    """The command text sets an environment variable that may make git read other configuration or run a program."""
    if not isinstance(text, str) or "=" not in text:
        return False
    if _GIT_ENV_RUN_RE.search(text):
        return True
    for m in _GIT_ENV_PROG_RE.finditer(text):
        value = m.group(1)
        if value[:1] in ("'", '"'):
            value = value[1:-1]
        if not _GIT_ENV_PROG_SAFE_RE.match(value.strip()):
            return True
    return False


def _git_cfg_args_risky(args):
    """git's own -c key=value / --config-env=key=VAR options (before the subcommand) set a key that may run a
    program (_git_cfg_risky)."""
    k = 0
    while k < len(args):
        a = args[k]
        if a == "-c" and k + 1 < len(args):
            key, eq, value = args[k + 1].partition("=")
            if _git_cfg_risky(key, value if eq else None):
                return True
        elif a.startswith("--config-env"):
            spec = a.partition("=")[2] if "=" in a else (args[k + 1] if k + 1 < len(args) else "")
            if _git_cfg_risky(spec.partition("=")[0]):
                return True
        if a in _GIT_VALUED:
            k += 2
            continue
        if a.startswith("-"):
            k += 1
            continue
        break
    return False


def _git_rule(args, ctx=None):
    """Rule for git ARGS: the subcommand's rule, else G8 when a -c / --config-env key may run a program."""
    rule = _git_sub_rule(args, ctx)
    if rule is None and _git_cfg_args_risky(args):
        return "G8"
    return rule


def _git_sub_rule(args, ctx=None):
    """Rule for git ARGS. ctx gives the project root / working directory: an absolute pathspec naming them, or a
    directory above them, is the whole tree."""
    k = 0
    while k < len(args):
        a = args[k]
        if a == "-c" and k + 1 < len(args) and _git_alias_cfg(args[k + 1]):
            return "G8"  # git -c alias.x=..: the subcommand name no longer says what runs
        if a.startswith("--config-env") and _git_alias_cfg(a.partition("=")[2] if "=" in a else
                                                          (args[k + 1] if k + 1 < len(args) else "")):
            return "G8"
        if a in _GIT_VALUED:
            k += 2
            continue
        if a.startswith("-"):
            k += 1
            continue
        break
    if k >= len(args):
        return None
    sub, rest = args[k], args[k + 1:]
    dd = rest.index("--") if "--" in rest else len(rest)
    opts, after = rest[:dd], rest[dd + 1:]

    valued = _GIT_SHORT_VALUED.get(sub, "")

    def flags(a):
        # letters of a short-option bundle up to the first option that takes a value: the rest is that value
        # (git restore -sSTABLE is --source=STABLE, not -S)
        out = ""
        for c in a[1:]:
            out += c
            if c in valued:
                break
        return out

    def short(letters, items=None):
        return any(_short_flags(a) and any(c in flags(a) for c in letters)
                   for a in (opts if items is None else items))

    def long_(*fulls):
        return any(_long_is(a, *fulls) for a in opts)

    if sub == "push":
        for a in rest:
            if a in ("-f", "-d") or _long_is(a, "--force", "--force-with-lease", "--force-if-includes", "--delete",
                                             "--mirror", "--prune"):
                return "G4"
            if _short_flags(a) and ("f" in a[1:] or "d" in a[1:]):
                return "G4"
            if not a.startswith("-") and (a.startswith("+") or (a.startswith(":") and len(a) > 1)):
                return "G4"
        return None
    if sub == "reset" and long_("--hard"):
        return "G5"
    if sub == "clean" and (long_("--force") or short("f")):
        return "G5"
    def opaque_path(paths):
        # a pathspec that starts with $VAR / $(..) / `..` ("$PWD", "$(pwd)") is decided at run time and may name the
        # whole tree (an absolute path); src/$f stays inside the directory it names
        return any(a.startswith(("$", "`")) for a in paths)

    if sub == "checkout":
        paths, explicit = _git_paths(sub, rest, dd)
        if any(_whole_tree(a) or _covers_tree(a, ctx) for a in paths) or long_("--force") or short("fB"):
            return "G5"
        if long_("--pathspec-from-file"):
            return "G5"  # the pathspec list is in a file or on stdin: it may name the whole tree
        if explicit and opaque_path(paths):
            return "G8"
    if sub == "switch" and (long_("--force", "--discard-changes", "--force-create") or short("fC")):
        return "G5"
    if sub == "restore":
        paths, explicit = _git_paths(sub, rest, dd)
        staged = long_("--staged") or short("S")
        worktree = long_("--worktree") or short("W")
        if worktree or not staged:
            if any(_whole_tree(a) or _covers_tree(a, ctx) for a in paths) or long_("--pathspec-from-file"):
                return "G5"
            if opaque_path(paths):
                return "G8"
    if sub == "branch":
        if short("D"):
            return "G5"
        if (long_("--delete") or short("d")) and (long_("--force") or short("f")):
            return "G5"
    if sub == "config":
        ops = [a for a in rest if not a.startswith("-")]
        for j, a in enumerate(ops):
            if _git_alias_cfg(a) and j + 1 < len(ops):
                return "G8"  # defines an alias: a later "git <alias>" hides what runs
        if len(ops) >= 2 and _git_cfg_risky(ops[0], ops[1]):
            return "G8"  # writes a key that may make a later git command run a program (core.hooksPath ...)
    return None


def _pipe_chain(segs, idx):
    out, seen = [], set()
    j = segs[idx].get("pipeFrom")
    while isinstance(j, int) and 0 <= j < len(segs) and j not in seen:
        seen.add(j)
        out.append(segs[j])
        j = segs[j].get("pipeFrom")
    return out


def _is_decode(seg):
    v, args = seg["verb"].lower(), seg.get("args") or []
    if v == "base64" and any(a in ("-d", "-D", "--decode") or (_short_flags(a) and "d" in a[1:]) for a in args):
        return True
    return v == "certutil" and any(a.lower() in ("-decode", "/decode", "-decodehex", "/decodehex") for a in args)


_RUNNER_SEP = (":::", "::::", ":::+", "::::+")
_PARALLEL_VALUED = {"-j", "--jobs", "-P", "--max-procs", "-S", "--sshlogin", "-a", "--arg-file", "-d", "--delimiter",
                    "-E", "-L", "-l", "-n", "-N", "--max-args", "--max-replace-args", "-I", "--replace", "--colsep",
                    "-C", "--timeout", "--delay", "--joblog", "--results", "--tmpdir", "--memfree", "--load",
                    "--workdir", "--wd", "--env", "--tag-string", "--retries", "--halt"}
_XARGS_VALUED = {"-a", "--arg-file", "-d", "--delimiter", "-E", "-e", "-L", "-l", "-n", "--max-args", "-P",
                 "--max-procs", "-s", "--max-chars", "--process-slot-var"}


# A parameter expansion in an argument ($x, ${x}, $1, $@ ..). The parser output carries no per-argument variable
# flag (its contract is fixed, p2.diff.parse), so a single-quoted '$x' matches too: the conservative side.
_ARG_VAR_RE = re.compile(r"\$[A-Za-z0-9_{@*#?!$-]")


class _Dyn(str):
    """An argv token the outer shell fills in at run time: a $var expansion (_ARG_VAR_RE). Its value is unknown when
    the gate judges the command, so a runner (xargs, find -exec, parallel) that takes it as its command name runs a
    command the gate cannot name. _segment_rule marks such runner arguments; _argv_deletes_eval reads the marks."""
    __slots__ = ()


class _DynSub(_Dyn):
    """A _Dyn token carrying $(...) or backticks (the parser's subst)."""
    __slots__ = ()


def _dyn_word(t):
    """One runner argv token as shell text for the dynamic-name check (_argv_deletes_eval): a literal token
    single-quoted (shlex.quote); a _Dyn token double-quoted so it stays an expansion and one word, as the outer shell
    passes it (a variable token with ", \\ and backticks escaped; a substitution token as written, $(...) bodies keep
    their own quoting). A substitution token that cannot be wrapped faithfully (a " outside $(...), a trailing
    backslash) becomes a bare unknown expansion: still dynamic when it names the command."""
    if not isinstance(t, _Dyn):
        return shlex.quote(t)
    if not isinstance(t, _DynSub):
        return '"%s"' % t.replace("\\", "\\\\").replace('"', '\\"').replace("`", "\\`")
    return '"%s"' % t if '"' not in t and not t.endswith("\\") else '"$__rg_dynamic"'


def _argv_deletes(tokens, budget=3, ctx=None):
    """The argv tokens (a command run by xargs, find -exec or parallel) delete files: the command, after the
    parser strips wrappers (sudo, env, ..) and unwraps sh -c / bash -c bodies, has a delete verb (any path spelling:
    /bin/rm, rm.exe), a dynamic verb, find -delete or another runner that deletes.
    With ctx the command is also evaluated with the full rule set (git push -f / reset --hard / clean -f, inline
    python / perl programs that delete, ..): any rule it hits counts, since the runner adds operands the gate
    cannot see.

    budget bounds the runner nesting (find -exec find -exec ..): it passes to the inner evaluation through
    ctx["runnerBudget"], which _segment_rule reads, so each level is evaluated once and the cost stays linear. A
    runner nested past the budget counts as deleting (the gate cannot see the innermost command). The parallel :::
    input lines _rules evaluates spend the same budget. With ctx the answer is memoized per (tokens, budget) for the
    evaluate call (_memo), and the work counts toward EVAL_WORK_CAP (_spend; past it the call ends as G0 deny).
    The inner evaluation runs with freeze off: the runner fills in operands ({}) the gate cannot place, so a write
    verb inside it is not judged as a frozen-path write (only deletion counts here)."""
    if not tokens:
        return False
    if budget <= 0:
        return True
    if not isinstance(ctx, dict):
        return _argv_deletes_eval(tokens, budget, None)
    if ctx.get("overflow"):
        return True
    key = ("argv", tuple((t, isinstance(t, _Dyn)) for t in tokens if isinstance(t, str)), budget)
    memo = _memo(ctx)
    if key not in memo:
        memo[key] = _argv_deletes_eval(tokens, budget, ctx)
    return memo[key]


def _argv_deletes_eval(tokens, budget, ctx):
    """_argv_deletes without the memo (tokens non-empty, budget > 0)."""
    text = " ".join(shlex.quote(t) for t in tokens if isinstance(t, str))
    parsed = _parse(ctx, text, "bash", 2, False, True)
    if "depth_exceeded" in (parsed.get("signals") or []) or (isinstance(ctx, dict) and ctx.get("overflow")):
        return True
    if any(isinstance(t, _Dyn) for t in tokens):
        # The outer shell expands $(...) / $var words before the runner starts. Judged as literals above and below
        # (as before), they cannot name a delete verb; written as the expansions they are, a command the runner
        # takes its name from is a dynamic verb, the G8 the gate gives $(echo rm) -rf ~ as a plain command
        # (ADR-047, fifth check: xargs $(echo rm) -rf and find -exec $CMD {} hid the verb). Only the command names
        # are read here: substitution bodies are judged where the outer command is, not a second time.
        dyn = _parse(ctx, " ".join(_dyn_word(t) for t in tokens if isinstance(t, str)), "bash", 2, False, True)
        if any(seg.get("verbDynamic") for seg in dyn.get("segments") or []):
            return True
    for seg in parsed.get("segments") or []:
        v = (seg.get("verb") or "").lower()
        a = seg.get("args") or []
        if seg.get("verbDynamic") or v in _XARGS_TARGETS:
            return True
        if isinstance(ctx, dict):
            continue  # nested find / xargs / parallel are judged once, by _rules below
        if v == "find" and _find_deletes(a, budget - 1, ctx):
            return True
        if v in ("xargs", "parallel") and _runner_deletes(v, a, budget - 1, ctx):
            return True
    if isinstance(ctx, dict):
        saved = {k: ctx.get(k) for k in ("bases", "freeze", "runnerBudget")}
        try:
            ctx["freeze"] = None
            ctx["runnerBudget"] = budget - 1
            hits = _rules(text, "bash", ctx, 2, budget - 1, None)
        finally:
            ctx.update(saved)
        if any(r is not None and r != "G10" for r in hits):  # G10 (snapshot update) is not destructive
            return True
    return False


RUNNER_BUDGET = 3  # runner nesting levels the gate follows (xargs / find -exec / parallel, _argv_deletes)
# Nested evaluation work one evaluate call may spend (ADR-047, fourth regression check): the characters of every
# distinct nested text the gate parses (substitution bodies, parallel ::: lines, inline-program commands, runner
# commands; _parse caches each parse) plus EVAL_SEG_WEIGHT per segment it judges there (parse and rule cost are
# linear in both; a unit is roughly 0.15-0.4 us, so the cap is well under a second of work). Identical nested texts
# are evaluated once per call (_memo), so repeated substitutions and the parallel ::: copies of one command cost their
# unique text only, and the cap does not limit what is judged: the depth budgets (maxUnwrapDepth, the runner budget)
# do that. Only a command whose unique nested work is past the cap ends as G0 deny (fail-closed). That is
# pathological and rare input: about 2 MB of distinct nested text, a parallel ::: line copying a body of more than a
# thousand segments per input, or runners nested ten deep (118 KB); no ordinary command comes near it. So the cap
# never weakens a verdict and the call stays far inside the hook timeout. The top-level text does not count (its cost
# is linear in the command length, as before the cap existed).
EVAL_WORK_CAP = 2000000
EVAL_SEG_WEIGHT = 100


def _runner_budget(ctx):
    """The runner nesting budget left at this point of the evaluation (ctx["runnerBudget"], RUNNER_BUDGET at the
    top level)."""
    rb = ctx.get("runnerBudget") if isinstance(ctx, dict) else None
    return RUNNER_BUDGET if rb is None else rb


def _memo(ctx):
    """The per-evaluate-call memo of nested results (_rules, _argv_deletes), kept in ctx["memo"]."""
    m = ctx.get("memo")
    if m is None:
        m = ctx["memo"] = {}
    return m


def _parse(ctx, text, kind, depth, ex, nested):
    """rg_shparse.parse (parse_ex when ex) of text, cached for the evaluate call in ctx["parses"]: the same nested
    text is often judged under several budgets (a runner command by _argv_deletes and as a parallel ::: line), and
    parsing is a pure function of these arguments. The result is shared: callers do not modify it. A nested text
    (nested=True) spends its length on a cache miss (_spend; the caller checks ctx["overflow"])."""
    if not isinstance(ctx, dict):
        return rg_shparse.parse_ex(text, kind, depth) if ex else rg_shparse.parse(text, kind, depth)
    cache = ctx.get("parses")
    if cache is None:
        cache = ctx["parses"] = {}
    key = (text, kind, depth, ex)
    hit = cache.get(key)
    if hit is None:
        if nested:
            _spend(ctx, text)
        hit = cache[key] = rg_shparse.parse_ex(text, kind, depth) if ex else rg_shparse.parse(text, kind, depth)
    return hit


def _hkey(x):
    """A hashable form of a bases list (lists become tuples, recursively) for a memo key."""
    if isinstance(x, (list, tuple)):
        return tuple(_hkey(y) for y in x)
    return x


def _spend(ctx, text, segs=0):
    """Count nested work in ctx["work"] (shared by the whole evaluate call): len(text) for a text parsed (once per
    distinct text, _parse) plus EVAL_SEG_WEIGHT per segment judged (once per distinct _rules call, _memo). True once
    past EVAL_WORK_CAP; ctx["overflow"] is then set and evaluate returns G0 deny (fail-closed)."""
    if not isinstance(ctx, dict):
        return False
    ctx["work"] = ctx.get("work", 0) + (len(text) if isinstance(text, str) else 0) + EVAL_SEG_WEIGHT * segs
    if ctx["work"] > EVAL_WORK_CAP:
        ctx["overflow"] = True
    return bool(ctx.get("overflow"))


def _runner_cmd(verb, args):
    """(command tokens, literal inputs | None) of xargs / parallel: the options are skipped; for parallel the
    inputs after ::: are returned when present (None = inputs come from stdin)."""
    valued = _PARALLEL_VALUED if verb == "parallel" else _XARGS_VALUED
    sep = next((k for k, a in enumerate(args) if a in _RUNNER_SEP), len(args)) if verb == "parallel" else len(args)
    head, k = args[:sep], 0
    while k < len(head):
        a = head[k]
        if a == "--":
            k += 1
            break
        if not a.startswith("-") or a == "-":
            break
        k += 2 if a in valued else 1
    inputs = None
    if verb == "parallel" and sep < len(args) and args[sep] in (":::", ":::+"):
        inputs = [a for a in args[sep + 1:] if a not in _RUNNER_SEP]
    return head[k:], inputs


def _runner_deletes(verb, args, budget=3, ctx=None):
    cmd, _inputs = _runner_cmd(verb, args)
    # any token before the ::: inputs that names a delete verb also counts (an option value the table does not know
    # shifts the command start; matching late is the conservative side)
    head = args[:next((k for k, a in enumerate(args) if a in _RUNNER_SEP), len(args))] if verb == "parallel" else args
    if any(rg_shparse._verb_name(a, "bash").lower() in _XARGS_TARGETS for a in head):
        return True
    return _argv_deletes(cmd, budget, ctx)


def _find_deletes(args, budget=3, ctx=None):
    for k, a in enumerate(args):
        if a == "-delete":
            return True
        if a in ("-exec", "-execdir", "-ok", "-okdir"):
            end = next((j for j in range(k + 1, len(args)) if args[j] in (";", "+")), len(args))
            if _argv_deletes(args[k + 1:end], budget, ctx):
                return True
    return False


def _runner_texts(seg):
    """Command lines GNU parallel runs for literal ::: inputs (at most 8): "{}" replaced by the input, otherwise the
    input appended. They are evaluated like plain segments, so parallel rm -rf ::: /etc is judged as rm -rf /etc.

    GNU parallel joins the command words with spaces and runs the line with a shell, so parallel 'rm -rf {}' and
    parallel -- 'rm -rf' are rm commands: the space-joined line is evaluated next to the word-quoted one. Without a
    command each input is itself the command line (parallel ::: 'rm -rf /etc')."""
    if seg.get("verbDynamic") or (seg.get("verb") or "").lower() != "parallel":
        return []
    args = [a for a in seg.get("args") or [] if isinstance(a, str)]
    cmd, inputs = _runner_cmd("parallel", args)
    if not inputs:
        return []
    out = []
    for x in inputs[:8]:
        if not cmd:
            texts = [x]
        else:
            argv = [t.replace("{}", x) for t in cmd] if any("{}" in t for t in cmd) else cmd + [x]
            line = " ".join(cmd)
            line = line.replace("{}", shlex.quote(x)) if "{}" in line else line + " " + shlex.quote(x)
            texts = [" ".join(shlex.quote(t) for t in argv), line]
        for t in texts:
            if t not in out:
                out.append(t)
    return out


def _segment_rule(segs, idx, ctx):
    seg = segs[idx]
    if seg.get("verbDynamic"):
        return "G8"
    verb = (seg.get("verb") or "").lower()
    args = seg.get("args") or []
    subst = seg.get("subst") or []
    params = seg.get("params") or {}

    # G7 / encoded pipelines
    fam = _interp_family(verb)
    if fam is not None or verb in _EXPR_CMDLETS:
        chain = _pipe_chain(segs, idx)
        if any(_is_decode(s) for s in chain):
            return "G8"
        downloaded = any((s.get("verb") or "").lower() in _DOWNLOADERS for s in chain)
        # shell / PowerShell / iex / python fed by a downloader keep the unconditional G7 (the 0.1.5 pipe-shell rule)
        if downloaded and fam not in ("node", "perl", "ruby"):
            return "G7"
        # an interpreter reading its program from a pipe runs text the gate cannot see
        if seg.get("pipeFrom") is not None:
            if fam in ("node", "perl", "ruby"):
                # node/perl/ruby running a script file or -e program only read piped data: G7 only when the
                # downloaded text is the program itself (stdin source)
                src = _interp_source(fam, args)
                from_stdin = src["src"] == "stdin" or (not src["progs"] and src["ambiguous"])
                if from_stdin:
                    return "G7" if downloaded else "G8"
            elif _reads_stdin("python" if fam == "python" else verb, args, params):
                return "G8"
        # a here-document fed to a script interpreter is a program the gate cannot see (the parser's heredoc_interp
        # signal covers the names it knows; this covers py, pypy3, python3.12, ..)
        if fam in ("python", "node", "perl", "ruby") and seg.get("heredoc") is not None:
            return "G8"
    if verb in _SOURCE_VERBS and (seg.get("pipeFrom") is not None or any(a in _STDIN_OPERANDS for a in args)):
        return "G8"
    if verb.startswith("-") and len(verb) > 1:
        # an option left in verb position means wrapper parsing was ambiguous; do not guess the command
        return "G8"
    if _INSTANCE_DESTRUCTIVE_RE.search(verb) or any(_INSTANCE_DESTRUCTIVE_RE.fullmatch(a.lower()) for a in args):
        return "G8"
    if verb in _SOURCE_VERBS and subst:
        if any(re.search(r"\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b", args[i], re.I)
               for i in subst if i < len(args)):
            return "G7"
        return "G8"
    if verb in _PS_LAUNCHERS:
        text = " ".join([v for v in params.values() if isinstance(v, str)] + args).lower()
        if _LAUNCH_DESTRUCTIVE_RE.search(text):
            return "G8"
    if _DOTNET_DESTRUCTIVE_RE.search(verb):
        return "G8"
    if verb == "invoke-expression":
        text = " ".join([v for v in params.values() if isinstance(v, str)] + args).lower()
        if any(re.search(r"(^|[\s(])" + re.escape(d) + r"\b", text) for d in _DOWNLOADERS):
            return "G7"
        if args or isinstance(params.get("command"), str):
            if "$" in text or "(" in text:
                return "G8"
    if fam is not None and subst:
        if any(re.search(r"\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b", args[i], re.I)
               for i in subst if i < len(args)):
            return "G7"
    if _is_decode(seg) and verb == "certutil":
        return "G8"

    # opaque arguments
    if verb == "eval" and any("$" in a or "`" in a for a in args):
        return "G8"
    if (verb in _DESTRUCTIVE or verb.startswith("mkfs")) and subst:
        return "G8"
    rb = _runner_budget(ctx)
    if verb in ("xargs", "parallel", "find"):
        # words the shell expands before the runner starts keep their run-time meaning (_Dyn, _dyn_word)
        dyn = set(subst) | {k for k, a in enumerate(args) if _ARG_VAR_RE.search(a)}
        rargs = [((_DynSub if k in subst else _Dyn)(a) if k in dyn else a) for k, a in enumerate(args)]
        if verb in ("xargs", "parallel") and _runner_deletes(verb, rargs, rb, ctx):
            return "G8"
        if verb == "find" and _find_deletes(rargs, rb, ctx):
            return "G8"

    # destructive rules
    if verb == "rm":
        return _rm_rule(args, ctx)
    if verb == "remove-item":
        return _remove_item_rule(segs, idx, ctx)
    if verb in _CMD_DELETE:
        return _cmd_delete_rule(args, ctx)
    if verb in ("robocopy", "reg", "takeown", "icacls"):
        win = _windows_rule(verb, args, ctx)
        if win:
            return win
    g3 = _g3(verb, args)
    if g3:
        return g3
    if verb == "git":
        return _git_rule(args, ctx)
    if verb in _SQL_CLIENTS:
        if any(_SQL_RE.search(a) for a in args) or (seg.get("heredoc") and _SQL_RE.search(seg["heredoc"])):
            return "G6"
    return None


# ---------------------------------------------------------------- freeze shell writes (R6)

# Write verbs checked while freeze is active (design 2.6, D-2c-05): verb -> how its write targets are found.
# "all" every operand, "sed" in-place files, "dest" cp destination, "install", "mv" every operand, "ln",
# "ps" PowerShell -Path/-LiteralPath/-FilePath and positionals, "pscopy" -Destination, "psmove" path and destination,
# "cmd" cmd.exe del/erase/rd operands (switches skipped, recursive or not).
# Commands not listed here (rsync, dd of=, curl -o, tar -x, git checkout, ..) are known limits (p2.freeze.limit.*).
_G9S_VERBS = {"tee": "all", "sed": "sed", "cp": "dest", "install": "install", "mv": "mv", "ln": "ln",
              "touch": "all", "truncate": "all", "rm": "all", "unlink": "all", "rmdir": "all", "shred": "all",
              "set-content": "ps", "add-content": "ps", "out-file": "ps", "clear-content": "ps", "new-item": "ps",
              "remove-item": "ps", "copy-item": "pscopy", "move-item": "psmove", "del": "cmd", "erase": "cmd",
              "rd": "cmd", "mklink": "cmd"}
# Link-creating forms whose link TARGET is a write target too while freeze is active (V032): a link inside the frozen
# paths that points outside them (or at the act directory) would let a later in-scope edit write through it.
_G9S_PS_LINK_TYPES = ("symboliclink", "junction", "hardlink")
# PowerShell aliases of the table cmdlets the parser keeps as plain words (review-16 sec.11); "copy"/"move" are also
# cmd built-ins with the same operand order.
_G9S_PS_ALIAS = {"sc": "set-content", "ac": "add-content", "clc": "clear-content", "ni": "new-item",
                 "cpi": "copy-item", "copy": "copy-item", "mi": "move-item", "move": "move-item"}
# Parameters of the table cmdlets (name -> "path" | "dest" | "name" | "switch" | "value"), so an abbreviated name
# (-Dest) resolves and a switch (-Append) does not swallow the path after it (review-16 sec.12).
_G9S_PS_COMMON = {"verbose": "switch", "debug": "switch", "whatif": "switch", "confirm": "switch",
                  "erroraction": "value", "warningaction": "value", "informationaction": "value",
                  "errorvariable": "value", "warningvariable": "value", "informationvariable": "value",
                  "outvariable": "value", "outbuffer": "value", "pipelinevariable": "value"}
_G9S_PS_PARAMS = {
    "set-content": {"path": "path", "literalpath": "path", "value": "value", "encoding": "value", "filter": "value",
                    "include": "value", "exclude": "value", "credential": "value", "stream": "value",
                    "passthru": "switch", "force": "switch", "nonewline": "switch", "asbytestream": "switch"},
    "clear-content": {"path": "path", "literalpath": "path", "filter": "value", "include": "value",
                      "exclude": "value", "credential": "value", "stream": "value", "force": "switch"},
    "out-file": {"filepath": "path", "literalpath": "path", "encoding": "value", "width": "value",
                 "inputobject": "value", "append": "switch", "force": "switch", "noclobber": "switch",
                 "nonewline": "switch"},
    "new-item": {"path": "path", "name": "name", "itemtype": "value", "value": "value", "credential": "value",
                 "force": "switch"},
    "remove-item": {"path": "path", "literalpath": "path", "filter": "value", "include": "value", "exclude": "value",
                    "credential": "value", "stream": "value", "recurse": "switch", "force": "switch"},
    "copy-item": {"path": "path", "literalpath": "path", "destination": "dest", "filter": "value", "include": "value",
                  "exclude": "value", "credential": "value", "fromsession": "value", "tosession": "value",
                  "container": "switch", "force": "switch", "passthru": "switch", "recurse": "switch"},
    "move-item": {"path": "path", "literalpath": "path", "destination": "dest", "filter": "value", "include": "value",
                  "exclude": "value", "credential": "value", "force": "switch", "passthru": "switch"},
}
_G9S_PS_PARAMS["add-content"] = _G9S_PS_PARAMS["set-content"]
_G9S_PS_PALIAS = {"lp": "literalpath", "pspath": "literalpath", "fp": "filepath", "ea": "erroraction",
                  "wa": "warningaction", "ev": "errorvariable", "ov": "outvariable", "wi": "whatif", "cf": "confirm",
                  "vb": "verbose", "db": "debug", "type": "itemtype", "target": "value"}


def _g9s_ps_kind(verb, name):
    """("path" | "dest" | "name" | "switch" | "value" | None, canonical name) of one PowerShell parameter name of a
    table cmdlet: exact name, alias, or a unique prefix as PowerShell resolves it. None = unknown or ambiguous."""
    table = dict(_G9S_PS_COMMON)
    table.update(_G9S_PS_PARAMS.get(verb, {}))
    name = name.lower()
    if verb == "out-file" and name == "path":  # -Path is an alias of Out-File -FilePath
        name = "filepath"
    if name in table:
        return table[name], name
    if name in _G9S_PS_PALIAS and _G9S_PS_PALIAS[name] in table:
        return table[_G9S_PS_PALIAS[name]], _G9S_PS_PALIAS[name]
    cands = [p for p in table if p.startswith(name)] if name else []
    if len(cands) == 1:
        return table[cands[0]], cands[0]
    return None, name


def _link_dir(link):
    """Folder of a link path ("." for a bare name)."""
    t = link.replace("\\", "/").rstrip("/")
    return t.rsplit("/", 1)[0] if "/" in t else "."


def _link_targets(targets, dirs, as_written=True):
    """Link targets for the G9s check. An absolute target as written; a relative one joined to each candidate link
    folder (a symbolic link resolves a relative target from its own folder), and also as written (from the working
    directory) when as_written is set (Windows PowerShell 5.1 New-Item resolves it there)."""
    out = []
    for t in targets:
        if not t:
            continue
        if re.match(r"^([\\/~]|[A-Za-z]:)", t):
            out.append(t)
            continue
        joined = [d.rstrip("\\/") + "/" + t for d in dirs if d and d != "."]
        out += joined + ([t] if as_written or not joined else [])
    return out


def _g9s_ps_values(verb, params, args, names):
    """Values of the named canonical parameters of a table cmdlet, one list per name (parser params first, then
    -Name value / -Name:value words). A value the parser computed stays as a non-string (caller decides)."""
    got = {n: [] for n in names}
    for k, v in (params or {}).items():
        canon = _g9s_ps_kind(verb, k)[1] if isinstance(k, str) else None
        if canon in got:
            got[canon].append(v)
    i = 0
    while i < len(args):
        a = args[i]
        i += 1
        if len(a) > 1 and a[0] == "-" and re.match(r"^-[A-Za-z][A-Za-z0-9]*(:.*)?$", a):
            raw, sep, val = a[1:].partition(":")
            kind, canon = _g9s_ps_kind(verb, raw)
            if sep:
                v = val
            elif kind != "switch" and i < len(args):
                v = args[i]
                i += 1
            else:
                continue
            if canon in got:
                got[canon].append(v)
    return tuple(got[n] for n in names)


def _g9s_ps_split(verb, params, args):
    """(paths, dests, names, positionals) of a table cmdlet from the parser's params and the remaining words. Words
    that still look like parameters (an alias the parser does not know) are split here; a value the parser gave to a
    switch is a positional again; an unknown or ambiguous parameter's value is kept as a path (conservative)."""
    paths, dests, names, pos = [], [], [], []

    def put(kind, value):
        if not isinstance(value, str):
            return
        if kind == "dest":
            dests.append(value)
        elif kind == "name":
            names.append(value)
        elif kind == "switch":
            pos.append(value)
        elif kind != "value":
            paths.append(value)

    for k, v in (params or {}).items():
        put(_g9s_ps_kind(verb, k)[0] if isinstance(k, str) else None, v)
    i = 0
    while i < len(args):
        a = args[i]
        i += 1
        if len(a) > 1 and a[0] == "-" and re.match(r"^-[A-Za-z][A-Za-z0-9]*(:.*)?$", a):
            raw, sep, val = a[1:].partition(":")
            kind = _g9s_ps_kind(verb, raw)[0]
            if sep:
                put(kind, val)
            elif kind != "switch" and i < len(args):
                put(kind, args[i])
                i += 1
            continue
        pos.append(a)
    return paths, dests, names, pos


def _freeze_paths(raw, nt):
    """Copy of rg_scope.freeze_paths (design D-2c-18): normalized "/" rels, or None if any entry is invalid (not 1..8
    strings of 1..256 characters, NUL, absolute, drive letter, ".." escape, empty or "." alone). nt folds the case."""
    try:
        if not isinstance(raw, list) or not 1 <= len(raw) <= 8:
            return None
        out = []
        for p in raw:
            if not isinstance(p, str) or not 1 <= len(p) <= 256 or "\0" in p:
                return None
            s = p.replace("\\", "/")
            if s.startswith("/") or re.match(r"^[A-Za-z]:", s):
                return None
            s = posixpath.normpath(s)
            if s in (".", "..") or s.startswith("../") or s.startswith("/"):
                return None
            out.append(s.lower() if nt else s)
        return out
    except Exception:
        return None


def _freeze_ctx(spec, root):
    """{"paths", "act", "actnt", "nt", "root"} for cfg_gate["freeze"] (rg_core.read_freeze: {"raw", "act"}) when its
    paths pass the semantic check and root is absolute, else None (freeze off for the shell). Never raises."""
    try:
        if not isinstance(spec, dict) or not isinstance(root, str) or not root or "\0" in root:
            return None
        nt = _is_nt(root)
        if not _is_abs(root, nt):
            return None
        paths = _freeze_paths(spec.get("raw"), nt)
        if not paths:
            return None
        act = spec.get("act")
        if _valid_path_str(act) is None:
            act = ".act"
        a, ant = _resolve(act, root)
        return {"paths": paths, "act": a, "actnt": ant, "nt": nt, "root": _norm(root, nt)}
    except Exception:
        return None


def _g9s_targets(seg):
    """(write targets, opaque) of one segment: its output redirections plus the write operands of a _G9S_VERBS verb
    (design 2.6). opaque is True when a PowerShell operand is computed at run time."""
    out = [r.get("target") for r in seg.get("redirects") or [] if isinstance(r, dict)]
    opaque = any(not isinstance(t, str) for t in out)
    out = [t for t in out if isinstance(t, str)]
    verb = (seg.get("verb") or "").lower()
    if not seg.get("verbDynamic"):
        verb = _G9S_PS_ALIAS.get(verb, verb)
    how = _G9S_VERBS.get(verb) if isinstance(_G9S_VERBS, dict) and not seg.get("verbDynamic") else None
    if how is None:
        return out, opaque
    args = [a for a in seg.get("args") or [] if isinstance(a, str)]
    if how == "cmd":  # cmd del / erase / rd / mklink: every operand (mklink: link and target), switches skipped
        return out + _cmd_args(args)[1], opaque
    if how.startswith("ps"):
        params = seg.get("params") if isinstance(seg.get("params"), dict) else {}
        named, dests, names, words = _g9s_ps_split(verb, params, args)
        pos, computed = _split_computed(words)
        if how == "pscopy":
            # Copy-Item SRC DEST: with -Path given the first positional is the destination
            out += dests + pos[(0 if named else 1):][:1]
        else:
            out += named + pos
            if how == "psmove":
                out += dests
        if names:  # New-Item -Name joins the name to -Path (or to the working directory)
            out += [b.rstrip("\\/") + "/" + x for b in (named or ["."]) for x in names]
        if verb == "new-item":  # New-Item -ItemType SymbolicLink|Junction|HardLink -Value|-Target <target>
            itype, link_targets = _g9s_ps_values(verb, params, args, ("itemtype", "value"))
            if any(isinstance(t, str) and t.lower() in _G9S_PS_LINK_TYPES for t in itype):
                link_dirs = [_link_dir(x) for x in named + pos[:1]] or ["."]
                out += _link_targets([t for t in link_targets if isinstance(t, str)], link_dirs)
                opaque = opaque or any(not isinstance(t, str) for t in link_targets)
        return out, opaque or computed
    valued = {"cp": "tS", "mv": "tS", "install": "tmogS", "ln": "tS", "touch": "dtr", "truncate": "sr",
              "shred": "ns", "sed": "efl"}.get(verb, "")
    lvalued = ("--target-directory", "--suffix", "--mode", "--owner", "--group", "--date", "--reference", "--size",
               "--iterations", "--expression", "--file", "--line-length")
    ops, vals, flags, opts, i = [], {}, set(), True, 0
    while i < len(args):
        a = args[i]
        i += 1
        if opts and a == "--":
            opts = False
        elif opts and a.startswith("--"):
            name, eq, v = a.partition("=")
            if name in lvalued and not eq and i < len(args):
                v, eq = args[i], "="
                i += 1
            flags.add(name)
            if eq:
                vals.setdefault(name, []).append(v)
        elif opts and a.startswith("-") and len(a) > 1:
            for k in range(1, len(a)):
                c = a[k]
                flags.add(c)
                if c in valued:
                    v = a[k + 1:]
                    if not v and i < len(args):
                        v = args[i]
                        i += 1
                    vals.setdefault(c, []).append(v)
                    break
                if verb == "sed" and c == "i":  # -i[SUFFIX]
                    break
        else:
            ops.append(a)
    tdir = vals.get("t", []) + vals.get("--target-directory", [])
    if how == "all":
        out += ops
    elif how == "sed":
        if "i" in flags or "--in-place" in flags:
            out += ops if flags & {"e", "f", "--expression", "--file"} else ops[1:]
    elif how == "mv":
        out += ops + tdir
    elif tdir:
        out += tdir
    elif how == "install" and flags & {"d", "D", "--directory"}:
        out += ops
    elif how == "ln" and len(ops) == 1:
        out.append(ops[0].replace("\\", "/").rstrip("/").split("/")[-1])
    else:
        out += ops[-1:]
    if how == "ln" and ("s" in flags or "--symbolic" in flags):
        # ln -s TARGET.. LINK|DIR: the link targets are checked too (V032), relative ones also from the link's folder
        srcs = ops if tdir else (ops[:-1] if len(ops) > 1 else ops)
        dirs = tdir or ([_link_dir(ops[-1]), ops[-1]] if len(ops) > 1 else ["."])
        out += _link_targets(srcs, dirs, as_written=False)
    return out, opaque


def _g9s(seg, ctx):
    """["G9s"] when a write target of seg breaks the active freeze (design 2.6 candidate steps), else [].

    Per target, first match: (1) a device (/dev/null, NUL, $null, ..) is ignored; (2) an unresolved variable or an
    unknown working directory is G9s; (3) a path in the act directory (freeze.json itself) is G9s; (4) a path outside
    root is ignored; (5) a root-relative path (worktree prefix stripped, as rg_scope.in_scope) outside the frozen
    paths is G9s. With an nt root a Windows 8.3 short name (act-prd-phase3 REQ-044) is G9s before (4) and (5): in the
    whole path outside root, in the root-relative part below it. With an nt root a Win32 device prefix (\\\\?\\, \\\\.\\,
    also with "/") is removed first; a device path naming no drive or UNC share is G9s (\\\\.\\NUL is a device).
    An internal error is G9s, never G0."""
    try:
        fz = ctx.get("freeze")
        if not fz:
            return []
        targets, opaque = _g9s_targets(seg)
        if opaque:
            return ["G9s"]
        root = ctx["root"]
        if "orphanBases" in seg:
            bases = []
            for bl in seg["orphanBases"]:
                bases = _merge(bases, bl if bl is not None else [root])
        else:
            bases = ctx.get("bases")
        for t in targets:
            if t in ("/dev/null", "/dev/stdout", "/dev/stderr") or t.startswith("/dev/fd/") \
                    or t.lower() in ("nul", "$null"):
                continue
            x = _expand(t, ctx["home"])
            if not x:
                return ["G9s"]
            if fz["nt"]:
                x, placed = _undevice(x)  # (1a) \\?\C:\a is C:\a (3C-04 sec.3c.02)
                if not placed:
                    if x[4:].lower() in ("nul", "con"):
                        continue
                    return ["G9s"]  # (1b) a device path that may name the act directory (fail-closed, as rg_freeze)
            if bases is not None and _cwd_relative(x):
                if any(b is None for b in bases):
                    return ["G9s"]
                cands = [_resolve(x, b) for b in bases]
            else:
                cands = [_resolve(x, root)]
            for n, nt in cands:
                if nt == fz["actnt"] and _under(n, fz["act"], nt):
                    return ["G9s"]
                r = fz["root"]
                if nt != fz["nt"] or not _under(n, r, nt):
                    if nt and fz["nt"] and _short_any([n]):
                        return ["G9s"]  # (4a) an 8.3 short name outside root may alias root itself
                    continue
                sep = "\\" if nt else "/"
                rel = "" if n == r else n[len(r) if r.endswith(sep) else len(r) + 1:].replace("\\", "/")
                if nt and _short_any([rel]):
                    return ["G9s"]  # (5a) an 8.3 short name below root cannot be placed in or out of the paths
                rels, parts = [rel], rel.split("/")
                if len(parts) >= 3 and tuple(parts[:2]) == (".claude", "worktrees") and parts[2] not in (".", "..") \
                        and re.match(r"^[A-Za-z0-9._-]{1,64}$", parts[2]):
                    rels.append("/".join(parts[3:]))
                if not any(c == p or c.startswith(p + "/") for c in rels for p in fz["paths"] if p):
                    return ["G9s"]
        return []
    except Exception:
        return ["G9s"]


# ---------------------------------------------------------------- G10 visual baseline update (design 2d 2.3(d))

# Playwright snapshot baseline update: "playwright test -u" / "--update-snapshots[=..]", run directly or through a
# package runner. Wrappers (env, sudo, timeout, VAR=x, PowerShell &, quoted verbs) are already stripped by rg_shparse;
# bash -c, pwsh -Command, $(..) and inline node -e bodies reach here again through _rules. Known limits: package.json
# scripts (npm test, yarn run ..), node .../cli.js, npx -c "..", xargs and Start-Process launchers.
_G10_VERBS = frozenset({"playwright", "npx", "bunx", "pnpx", "pnpm", "yarn", "npm", "bun"})
_G10_SUFFIXES = (".cmd", ".exe", ".ps1", ".bat")
_G10_RUNNERS = ("npx", "bunx", "pnpx")
_G10_RUNNER_VALUED = ("-p", "--package")
_G10_PM_VALUED = ("-C", "--dir", "--prefix", "--cwd", "--filter", "-w", "--workspace")
_G10_EXEC = ("exec", "dlx", "x")
_G10_FLAGS = ("-u", "--update-snapshots")
_G10_FLAG_PREFIXES = ("--update-snapshots=", "-u=")
_G10_SHORT_VALUED = "cgGj"  # playwright test short options that take a value: the rest of a cluster is that value
_G10_PKG_RE = re.compile(r"^(?:@playwright/test|playwright)(?:@[^\s/]+)?$")


def _g10_tool(tok):
    """Lower-case basename of tok ("\\" read as "/") without one _G10_SUFFIXES suffix; "" when tok is not a str."""
    if not isinstance(tok, str):
        return ""
    t = tok.replace("\\", "/").rsplit("/", 1)[-1].lower()
    for suf in _G10_SUFFIXES:
        if t.endswith(suf):
            return t[:-len(suf)]
    return t


def _g10_is_pw(tok):
    """tok names the Playwright CLI: a playwright executable or a playwright / @playwright/test package spec."""
    return isinstance(tok, str) and (_g10_tool(tok) == "playwright" or _G10_PKG_RE.match(tok.lower()) is not None)


def _g10_skip(args, i, valued):
    """Index of the first operand at or after i (after "--" when present), skipping options; options in valued take
    the next argument. None for -c/--call (an inline command string). May return len(args)."""
    while i < len(args):
        a = args[i]
        if a == "--":
            return i + 1
        if not isinstance(a, str) or not a.startswith("-") or a == "-":
            return i
        if a in ("-c", "--call"):
            return None
        i += 2 if a in valued else 1
    return i


def _g10_flag(a):
    """a is a snapshot update flag: -u, --update-snapshots, their "=" forms, or a short cluster that reaches "u"
    before a value-taking letter (-xu, -uall: the CLI reads -u with an attached mode)."""
    if not isinstance(a, str):
        return False
    if a in _G10_FLAGS or a.startswith(_G10_FLAG_PREFIXES):
        return True
    if len(a) < 3 or a[0] != "-" or a[1] == "-":
        return False
    for ch in a[1:]:
        if ch == "u":
            return True
        if ch in _G10_SHORT_VALUED or not ch.isalpha():
            return False
    return False


def _g10(verb, args):
    """"G10" when verb + args run "playwright test" with a snapshot update flag, else None."""
    v = _g10_tool(verb)
    rest = None
    if v == "playwright":
        rest = args
    elif v in _G10_RUNNERS:
        i = _g10_skip(args, 0, _G10_RUNNER_VALUED)
        if i is not None and i < len(args) and _g10_is_pw(args[i]):
            rest = args[i + 1:]
    elif v in ("pnpm", "yarn", "npm", "bun"):
        i = _g10_skip(args, 0, _G10_PM_VALUED)
        if v == "yarn" and i is not None and i + 1 < len(args) and args[i] == "workspace":
            i = _g10_skip(args, i + 2, _G10_PM_VALUED)  # yarn workspace <name> <command ..>
        if i is not None and i < len(args):
            a = args[i]
            if isinstance(a, str) and a.lower() in _G10_EXEC:
                j = _g10_skip(args, i + 1, _G10_RUNNER_VALUED)
                if j is not None and j < len(args) and _g10_is_pw(args[j]):
                    rest = args[j + 1:]
            elif v in ("pnpm", "yarn") and _g10_is_pw(a):
                rest = args[i + 1:]
    if rest and rest[0] == "--":
        rest = rest[1:]  # npm exec playwright -- test -u: npm drops the "--"
    if not rest or rest[0] != "test":
        return None
    for a in rest[1:]:
        if _g10_flag(a):
            return "G10"
    return None


def _g10_seg(seg):
    """["G10"] when segment seg updates Playwright snapshot baselines, else []. A dynamic verb is left to G8. An
    internal error (the verb guard included) is G10 ask for this segment, never G0."""
    try:
        if seg.get("verbDynamic"):
            return []
        verb = seg.get("verb")
        if _g10_tool(verb) not in _G10_VERBS:
            return []
        return ["G10"] if _g10(verb, list(seg.get("args") or [])) == "G10" else []
    except Exception:
        return ["G10"]


# ---------------------------------------------------------------- combination

def _action(rule, actions):
    if rule in ADJUSTABLE and isinstance(actions, dict):
        v = actions.get(rule)
        if v in ("deny", "ask") or (v == "off" and rule not in NO_OFF):
            return None if v == "off" else v
    return DEFAULT_ACTION.get(rule)


def _shell_kind(shell):
    return "pwsh" if str(shell).lower() in ("pwsh", "powershell") else "bash"


_SIGNAL_G8 = ("nonascii_verb", "heredoc_interp", "definition", "depth_exceeded", "encoded", "normalized_meta")
_PROC_SUBST_RE = re.compile(r"(?<![$<>\\])[<>]\((?!\()")


def _body_at(text, i, olen):
    """(body, end) of the group whose opener (olen characters, e.g. "$(") starts at text[i]: the text up to the
    matching ")" by parenthesis depth outside quotes, and the index just past it. An unterminated body runs to the
    end of the text. The scan reads only the group itself (ADR-047, fifth regression check: callers walk a long
    command group by group, so the whole walk stays linear in the command length)."""
    n = len(text)
    j, depth, quote = i + olen, 1, None
    while j < n and depth:
        c = text[j]
        if quote:
            if c == quote:
                quote = None
        elif c in "'\"":
            quote = c
        elif c == "`":
            j += 1
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
        j += 1
    return (text[i + olen:j - 1] if not depth else text[i + olen:j]), j


def _balanced_bodies(text, opens):
    """Bodies of the substitutions starting with any prefix in opens (e.g. "$(") in a PowerShell word, matched by
    parenthesis depth outside quotes. An unterminated body runs to the end of the text. Each opener is found with
    str.find and its next position is reused until the walk passes it, so the cost is linear in the text."""
    out, i, n = [], 0, len(text)
    nxt = {o: -2 for o in opens}
    while i < n:
        best, hit = n, None
        for o in opens:
            p = nxt[o]
            if p != -1 and p < i:
                p = nxt[o] = text.find(o, i)
            if p != -1 and p < best:  # equal positions cannot happen for distinct openers ending in "("
                best, hit = p, o
        if hit is None:
            break
        body, i = _body_at(text, best, len(hit))
        out.append(body)
    return [b for b in out if b.strip()]


def _subst_texts(arg, kind):
    """Command texts the shell runs while expanding one argument: $(...), backticks and <(...)/>(...) in bash,
    $(...) and @(...) in PowerShell. Non-destructive outer verbs still execute these bodies (finding: a delete wrapped
    in a substitution must be judged like the same delete written as a plain segment)."""
    if kind == "bash":
        return rg_shparse._subst_bodies(_PROC_SUBST_RE.sub("$(", arg))
    return _balanced_bodies(arg, ("$(", "@("))


def _first_body(text, i, opener, memo):
    """The first non-blank body of the group chain starting at text[i] (which starts with opener): the group at i,
    then the group at the next opener after its end, and so on; None when every group to the end is blank. This is
    _balanced_bodies(text[i:], (opener,))[:1] without the copy and without matching the rest of the text: only the
    groups up to the first non-blank one are read, and memo (one dict per opener and call) records each chain
    position's answer so runs of blank groups such as "() () ()" are read once, not once per start."""
    chain, s, found = [], i, None
    while s != -1:
        if s in memo:
            found = memo[s]
            break
        chain.append(s)
        body, end = _body_at(text, s, len(opener))
        if body.strip():
            found = body
            break
        s = text.find(opener, end)
    for p in chain:
        memo[p] = found
    return found


def _ps_group_texts(text):
    """Top-level PowerShell (...), $(...) and @(...) bodies of a command line, outside quotes ($(...) also inside
    double quotes). The parser splits a group into separate tokens and binds its -Switches to the outer cmdlet, so
    groups are taken from the raw text; nested groups are found when the body itself is evaluated.
    Each group is matched once from its opener (_first_body), so the walk is linear in the command length; matching
    the whole remaining text at every group made thousands of $(...) groups quadratic (ADR-047, fifth check)."""
    out, i, n = [], 0, len(text)
    memo_dq, memo_par = {}, {}
    while i < n:
        c = text[i]
        if c == "`":
            i += 2
            continue
        if c == "'":
            j = text.find("'", i + 1)
            i = n if j < 0 else j + 1
            continue
        if c == '"':
            j = i + 1
            while j < n and text[j] != '"':
                if text[j] == "`":
                    j += 2
                    continue
                if text.startswith("$(", j):
                    body = _first_body(text, j, "$(", memo_dq)
                    if body is not None:
                        out.append(body)
                    j += len(body) + 3 if body is not None else 2
                    continue
                j += 1
            i = j + 1
            continue
        if c == "(":
            body = _first_body(text, i, "(", memo_par)
            if body is not None:
                out.append(body)
            i += len(body) + 2 if body is not None else 1
            continue
        i += 1
    return out


def _case_arm(seg):
    """For a bash case arm segment ("pat ) cmd args" after parsing), a copy of seg whose verb/args are the arm's
    command, or None when seg carries no arm."""
    args = seg.get("args") or []
    if ")" not in args:
        return None
    k = args.index(")")
    words = [rg_shparse._W(t, sub=("$(" in t or "`" in t or "<(" in t or ">(" in t), var="$" in t)
             for t in args[k + 1:]]
    words = rg_shparse._strip_wrappers(words)
    if not words:
        return None
    vw = words[0]
    arm = dict(seg)
    arm.update({"verb": vw.v if (vw.sub or vw.var) else rg_shparse._verb_name(vw.v, "bash"),
                "args": [w.v for w in words[1:]], "subst": [i for i, w in enumerate(words[1:]) if w.sub],
                "verbDynamic": bool(vw.sub or vw.var), "pipeFrom": None, "params": {}})
    return arm


def _nested_texts(seg, kind):
    """Command texts executed while expanding seg's arguments (bash substitution bodies). PowerShell groups are taken
    from the raw command text instead (_ps_group_texts)."""
    if kind != "bash":
        return []
    args = seg.get("args") or []
    texts = []
    for i in seg.get("subst") or []:
        if 0 <= i < len(args):
            texts.extend(_subst_texts(args[i], kind))
    return texts


# ---------------------------------------------------------------- inline program backstop (REQ-004, ADR-013)
# An interpreter given its program on the command line (python -c, node -e, perl -e, ruby -e) runs text the shell
# grammar cannot judge. Destructive file/SQL APIs in that text are G8; string literals passed to exec calls are
# evaluated as bash commands (shared nesting budget). Names built at run time are a known limit (design D-12).
_INLINE_API = ("rmtree", "remove_tree", "unlink", "rmdir", "removedirs", "os.remove", "rmSync", "rmdirSync",
               "unlinkSync", "fs.rm", "rm_rf", "rm_r", "FileUtils.rm", "remove_dir", "remove_entry", "remove_file",
               "File.delete")                                    # case-insensitive, identifier boundaries
# node fs.rm spellings the token list misses (act-prd-phase2 2a #8, phase3 D-3-17): require('fs').rm,
# require("fs/promises").rm, (fs.)promises.rm, fs . rm, fs['rm'], each "." also as "?." (3C-04 sec.3c.11). All linear
# (no nested quantifiers).
_INLINE_API_RE = (re.compile(r"\??\.\s*promises\s*\??\.\s*rm(?![\w$])", re.I),
                  re.compile(r"require\s*\(\s*['\"`](?:node:)?fs(?:/promises)?['\"`]\s*\)\s*\??\.\s*rm(?![\w$])", re.I),
                  re.compile(r"(?<![\w$])fs\s*\??\.\s*rm(?![\w$])", re.I),
                  re.compile(r"\[\s*['\"`]rm['\"`]\s*\]"))
# a destructuring pattern binding rm: const {rm} = require('fs'), ({ rm }) => .., import { rm } from 'fs'
_INLINE_DESTRUCT_RE = re.compile(r"\{([^{}]*)\}(?=\s*(?:=(?![=>])|\)\s*=>|from\b))")
_INLINE_RM_NAME_RE = re.compile(r"(?<![\w$.])rm(?![\w$])")
_INLINE_SQL = (re.compile(r"\bDROP\s+(TABLE|DATABASE|SCHEMA)\b", re.I), re.compile(r"\bTRUNCATE\s+TABLE\b", re.I),
               re.compile(r"\bTRUNCATE\s+[A-Za-z_\"\[`]"))          # the last one: upper-case TRUNCATE only
# exec calls whose string arguments run as shell commands; bare python names cover `from os import system`
_INLINE_EXEC = {"python": ("os.system", "os.popen", "subprocess.run", "subprocess.call", "subprocess.Popen",
                           "subprocess.check_call", "subprocess.check_output", "subprocess.getoutput",
                           "subprocess.getstatusoutput", "system", "popen", "run", "call", "Popen", "check_call",
                           "check_output", "getoutput", "getstatusoutput", "os.execl", "os.execle", "os.execlp",
                           "os.execlpe", "os.execv", "os.execve", "os.execvp", "os.execvpe"),
                "node": ("exec", "execSync", "spawn", "spawnSync", "execFile", "execFileSync"),
                "perl": ("system", "exec", "qx", "`", "readpipe"),
                "ruby": ("system", "exec", "spawn", "%x", "`", "popen", "popen2", "popen2e", "popen3", "capture2",
                         "capture2e", "capture3")}


def _inline_hits(prog):
    """True when an inline program names a destructive file API (_INLINE_API, case-insensitive) or carries a
    destructive SQL statement (_INLINE_SQL, also after \\t \\n \\r escapes become blanks). A token whose first (last)
    character is an identifier character must not follow (precede) one: p.unlink() and os.unlink(x) hit, rmtreex does
    not. The raw text is read, so an imported alias (`from shutil import rmtree as r`) still hits. The node fs.rm
    spellings of _INLINE_API_RE and a destructuring pattern that binds rm ({rm} = .., ({ rm }) =>, import { rm } from)
    hit too (2a #8)."""
    if not isinstance(prog, str) or not prog:
        return False
    low, n = prog.lower(), len(prog)
    for tok in _INLINE_API:
        t = tok.lower()
        k = low.find(t)
        while k >= 0:
            end = k + len(t)
            if not ((t[0].isalnum() or t[0] == "_") and k > 0 and (low[k - 1].isalnum() or low[k - 1] == "_")) and \
                    not ((t[-1].isalnum() or t[-1] == "_") and end < n and (low[end].isalnum() or low[end] == "_")):
                return True
            k = low.find(t, k + 1)
    if any(p.search(prog) for p in _INLINE_API_RE):
        return True
    if any(_INLINE_RM_NAME_RE.search(m.group(1)) for m in _INLINE_DESTRUCT_RE.finditer(prog)):
        return True
    flat = re.sub(r"\\[tnr]", " ", prog)
    return any(p.search(prog) or p.search(flat) for p in _INLINE_SQL)


def _exec_args(fam, prog):
    """(command texts, unterminated) of the exec calls (_INLINE_EXEC[fam]) in an inline program, in order.

    After a call name (identifier boundaries) the scanner skips blanks and an optional "(" (python and node calls
    need it) and reads the first argument; it is not a regular expression: backslash escapes are skipped and nested
    brackets counted.
      - a string literal ('..', "..", backticks, python triple quotes and r/b/u/f prefixes, perl q/qq/qx{..}, ruby
        %x{..}) is a command; escapes \\n \\t \\xHH \\uHHHH are decoded (raw and single-quoted perl/ruby text is not)
      - a list of string literals ([..], (..), perl qw, ruby %w) is an argv joined with blanks; items outside a plain
        character set are single-quoted (['rm','-rf','/tmp/x y'] -> rm -rf '/tmp/x y')
      - literals separated by commas continue the argv (ruby system("rm","-rf","/")) up to the first non-literal; a
        following all-literal list joins it (node spawn('rm', ['-rf', '/']))
      - literal + literal (perl ".", python adjacency) is one literal; literal + non-literal ends with an opaque
        run-time value ($RG_OPAQUE, which destructive verbs judge opaque), as do python f-string {..} fields
      - a variable, a list holding a non-literal and a node template with ${..} are not judged (known limit)
    unterminated is True when a literal or a list never closes (design 2.2.3(c) boundary table)."""
    names = _INLINE_EXEC.get(fam) or ()
    if not isinstance(prog, str) or not names:
        return [], False
    n = len(prog)
    opaque = "$RG_OPAQUE"
    pairs = {"(": ")", "[": "]", "{": "}", "<": ">"}
    esc = {"n": "\n", "t": "\t", "r": "\r", "\\": "\\", "'": "'", '"': '"', "`": "`", "0": "\0"}
    py_lit = re.compile(r"([rRbBuUfF]{0,2})('''|\"\"\"|'|\")")
    q_lit = {"perl": re.compile(r"(qq|qx|qw|q)\s*([^\sA-Za-z0-9_])"),
             "ruby": re.compile(r"%([qQxwWi]?)([^\sA-Za-z0-9_])")}.get(fam)
    open_at = []  # start of each unterminated literal met
    work = [0, 32 * n + 4096]  # characters scanned, cap: past the cap the program is undecidable (ADR-013)

    def spend(c):
        work[0] += c + 1
        if work[0] > work[1]:
            raise OverflowError("inline program scan budget")

    def in_string(k):
        # k lies inside (or is the closing quote of) a complete top-level string literal: an exec name there is text,
        # not a call, so an "unterminated" argument read from inside it is not a finding
        i = 0
        while i < k:
            spend(0)
            lit = literal(i) if prog[i] in "'\"`rRbBuUfFq%" else None
            if lit is None:
                i += 1
            elif lit[0] == "open":
                return False
            elif lit[2] > k:
                return True
            else:
                i = lit[2]
        return False

    def ident(k):
        return 0 <= k < n and (prog[k].isalnum() or prog[k] == "_")

    def ws(k):
        while k < n and prog[k] in " \t\r\n":
            k += 1
        return k

    def unescape(body):
        def one(m):
            e = m.group(1)
            return chr(int(e[1:], 16)) if len(e) > 1 else esc.get(e, "\\" + e)
        return re.sub(r"\\(x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|.)", one, body, flags=re.S)

    def quoted(k, close, nest=None):
        # (body, index after the closer) of a literal whose opener ends before k, or (None, n) when unterminated
        depth, j = 0, k
        while j < n:
            c = prog[j]
            if c == "\\":
                j += 2
                continue
            if nest and c == nest:
                depth += 1
            elif c == close:
                if depth == 0:
                    spend(j - k)
                    return prog[k:j], j + 1
                depth -= 1
            j += 1
        spend(n - k)
        return None, n

    def literal(k):
        # ("str", text, end) | ("list", items, end) | ("open", None, n) | ("tmpl", None, end) | None; an "open"
        # result records its start in open_at
        if k >= n:
            return None
        c = prog[k]
        if c == "\\" and k + 1 < n and prog[k + 1] in "'\"`":
            # a literal written inside another string with escaped quotes: exec('os.system(\'rm -rf /\')')
            e = prog.find("\\" + prog[k + 1], k + 2)
            spend((n if e < 0 else e) - k)
            if e < 0:
                open_at.append(k)
                return ("open", None, n)
            return ("str", unescape(prog[k + 2:e]), e + 2)
        if fam == "python":
            m = py_lit.match(prog, k) if c in "'\"rRbBuUfF" else None
            if not m or ident(k - 1):
                return None
            pre, q, start = m.group(1).lower(), m.group(2), m.end()
            if len(q) == 3:
                e = prog.find(q, start)
                spend((n if e < 0 else e) - k)
                if e < 0:
                    open_at.append(k)
                    return ("open", None, n)
                body, end = prog[start:e], e + 3
            else:
                body, end = quoted(start, q)
                if body is None:
                    open_at.append(k)
                    return ("open", None, n)
            if "r" not in pre:
                body = unescape(body)
            if "f" in pre:
                body = re.sub(r"(?<!\{)\{[^{}]*\}(?!\})", opaque, body)
            return ("str", body, end)
        if c in "'\"`":
            body, end = quoted(k + 1, c)
            if body is None:
                open_at.append(k)
                return ("open", None, n)
            if fam == "node" and c == "`" and "${" in body:
                return ("tmpl", None, end)
            if c == "'" and fam in ("perl", "ruby"):
                return ("str", body.replace("\\\\", "\\").replace("\\'", "'"), end)
            return ("str", unescape(body), end)
        m = q_lit.match(prog, k) if q_lit is not None and c in "q%" else None
        if not m or ident(k - 1):
            return None
        op, kind = m.group(2), m.group(1)
        body, end = quoted(m.end(), pairs.get(op, op), op if op in pairs else None)
        if body is None:
            open_at.append(k)
            return ("open", None, n)
        if kind in ("qw", "w", "W", "i"):
            return ("list", body.split(), end)
        return ("str", body if kind == "q" else unescape(body), end)

    def skip_group(k):
        # index after the bracket group opened at prog[k], skipping string literals; None when it never closes
        stack, j = [], k
        while j < n:
            spend(0)
            c = prog[j]
            if c in "'\"`":
                body, j = quoted(j + 1, c)
                if body is None:
                    return None
                continue
            if c == "\\":
                j += 2
                continue
            if c in "([{":
                stack.append(pairs[c])
            elif c in ")]}":
                if not stack or stack.pop() != c:
                    return None
                if not stack:
                    return j + 1
            j += 1
        return None

    def argv(items):
        return " ".join(x if re.match(r"^[A-Za-z0-9_\-+=.,:/@%~*?]+$", x) else "'" + x.replace("'", "'\\''") + "'"
                        for x in items)

    def list_arg(k):
        # (items | None, end, unterminated) of the list opened at prog[k]; None when an item is not a literal
        close, items, j = pairs[prog[k]], [], ws(k + 1)
        while True:
            if j < n and prog[j] == close:
                return items, j + 1, False
            lit = literal(j) if j < n else ("open", None, n)
            if lit is not None and lit[0] == "str":
                items.append(lit[1])
                j = ws(lit[2])
                if j < n and prog[j] == ",":
                    j = ws(j + 1)
                    continue
                if j < n and prog[j] == close:
                    continue
            end = skip_group(k) if lit is None or lit[0] != "open" else None
            if end is None:
                open_at.append(k)  # the list never closes; judged from where it starts
                return None, n, True
            return None, end, False

    def concat(text, j):
        # text extended by literal terms joined with + (perl .) or python adjacency; (text, end, unterminated)
        ops = "." if fam == "perl" else "+"
        while True:
            k = ws(j)
            if k < n and prog[k] in ops:
                lit = literal(ws(k + 1))
                if lit is not None and lit[0] == "open":
                    return text, n, True
                if lit is None or lit[0] != "str":
                    return text + opaque, k, False
            elif fam == "python" and literal(k) is not None:
                lit = literal(k)
                if lit[0] == "open":
                    return text, n, True
            else:
                return text, j, False
            text, j = text + lit[1], lit[2]

    def call_args(k):
        # (command text | None, end, unterminated) of one call's arguments starting at prog[k]
        if k < n and prog[k] in "[(":
            items, end, open_ = list_arg(k)
            return (argv(items) if items else None), end, open_
        parts, j = [], k
        while True:
            lit = literal(j)
            if lit is None or lit[0] == "tmpl":
                break
            if lit[0] == "open":
                return None, n, True
            if lit[0] == "list":
                parts.extend(lit[1])
                j = lit[2]
                break
            text, j, open_ = concat(lit[1], lit[2])
            if open_:
                return None, n, True
            parts.append(text)
            e = ws(j)
            if text.endswith(opaque) or e >= n or prog[e] != ",":
                break
            j = ws(e + 1)
            if j < n and prog[j] == "[":
                items, end, open_ = list_arg(j)
                if open_:
                    return None, n, True
                if items:
                    parts.extend(items)
                    j = end
                break
        if not parts:
            return None, j, False
        return (parts[0] if len(parts) == 1 else argv(parts)), j, False

    pat = re.compile("|".join(re.escape(x) for x in sorted(names, key=len, reverse=True)))

    def scan(cmds):
        i = 0
        while i < n:
            m = pat.search(prog, i)
            if m is None:
                break
            name, k = m.group(0), m.start()
            if (ident(k) and ident(k - 1)) or (ident(m.end() - 1) and ident(m.end())):
                i = k + 1
                continue
            if name in ("`", "qx", "%x"):
                lit = literal(k)
                if lit is not None and lit[0] == "open":
                    if not in_string(open_at[-1]):
                        return cmds, True
                    lit = None
                if lit is not None and lit[0] == "str":
                    cmds.append(lit[1])
                i = lit[2] if lit is not None else m.end()
                continue
            j = ws(m.end())
            if j < n and prog[j] == "(":
                j = ws(j + 1)
            elif fam in ("python", "node"):
                i = m.end()
                continue
            del open_at[:]
            text, end, open_ = call_args(j)
            if open_:
                if not open_at or not in_string(open_at[-1]):
                    return cmds, True
                i = m.end()
                continue
            if text is not None:
                cmds.append(text)
                i = max(end, m.end())
            else:
                i = m.end()
        return cmds, False

    cmds = []
    try:
        return scan(cmds)
    except OverflowError:
        return cmds, True  # scan budget spent: undecidable


def _rules(command, kind, ctx, depth, budget, bases):
    """Rule ids for one command text. Substitution bodies and case arms are evaluated recursively (budget bounds the
    nesting; running out is G8). bases is the working-directory list the text starts in (None = root).
    A nested call (budget not None) is memoized for the evaluate call by every input its result depends on (text,
    shell kind, depth, budget, bases, runner budget, freeze on/off), so an identical nested text is evaluated once and
    repeated or copied substitutions cannot grow the work exponentially; the distinct work counts toward
    EVAL_WORK_CAP (_spend), past which the call ends as G0 deny."""
    if budget is None:
        return _rules_eval(command, kind, ctx, depth, budget, bases)
    if ctx.get("overflow"):
        return ["G0"]
    key = ("rules", command, kind, depth, budget, _hkey(bases), ctx.get("runnerBudget"), ctx.get("freeze") is None)
    memo = _memo(ctx)
    hit = memo.get(key)
    if hit is not None:
        return list(hit)
    out = _rules_eval(command, kind, ctx, depth, budget, bases)
    if ctx.get("overflow"):
        return ["G0"]
    memo[key] = tuple(out)
    return out


def _rules_eval(command, kind, ctx, depth, budget, bases):
    """_rules without the memo."""
    parsed = _parse(ctx, command, kind, depth, bool(ctx.get("freeze")), budget is not None)
    signals = parsed.get("signals") or []
    if "unparsable" in signals:
        return ["G0"] if budget is None else ["G8"]
    segs = list(parsed.get("segments") or [])
    if budget is not None and _spend(ctx, None, len(segs)):  # judging a segment costs too
        return ["G0"]
    if kind == "bash":
        in_case = False
        for i, s in enumerate(segs):
            if (s.get("verb") or "") == "case" and not s.get("verbDynamic"):
                in_case = True
            if in_case:
                arm = _case_arm(s)
                if arm is not None:
                    segs[i] = arm
    text = command if isinstance(command, str) else ""
    ambiguous = "||" in text or (kind == "bash" and re.search(r"\(|(?<![&>|])&(?![&>])", text) is not None)
    left = depth if budget is None else budget
    stack, rules = [[0, bases, []]], []
    for i in range(len(segs)):
        d = segs[i].get("depth", 0)
        while len(stack) > 1 and stack[-1][0] > d:
            stack.pop()
        ctx["bases"] = stack[-1][1]
        rules.append(_segment_rule(segs, i, ctx))
        rules.extend(_g10_seg(segs[i]))
        if ctx.get("freeze"):
            rules.extend(_g9s(segs[i], ctx))
        sub_kind = "pwsh" if kind == "pwsh" else "bash"
        cur = ctx["bases"]
        # a parallel ::: input line runs inside the runner: it spends one level of the runner budget, like the
        # command _argv_deletes evaluates, so nested parallel fan-out stays bounded; it is not a substitution, so it
        # keeps the substitution depth (maxUnwrapDepth) of its segment (parallel echo $(echo $(date)) ::: a stays None)
        bodies = [(b, False) for b in _nested_texts(segs[i], sub_kind)] + [(b, True) for b in _runner_texts(segs[i])]
        for body, in_runner in bodies:
            rb = _runner_budget(ctx)
            if (rb <= 0) if in_runner else (left <= 0):
                rules.append("G8")
                break
            saved_rb = ctx.get("runnerBudget")
            if in_runner:
                ctx["runnerBudget"] = rb - 1
            try:
                rules.extend(_rules(body, sub_kind, ctx, depth, left if in_runner else left - 1, cur))
            finally:
                ctx["runnerBudget"] = saved_rb
        fam = _interp_family((segs[i].get("verb") or "").lower())
        if fam in ("python", "node", "perl", "ruby") and not segs[i].get("verbDynamic"):
            # inline program backstop: when option parsing is ambiguous every argument is a program candidate
            src = _interp_source(fam, segs[i].get("args") or [])
            texts = src["progs"] or ((segs[i].get("args") or []) if src["ambiguous"] else [])
            for prog in texts:
                if _inline_hits(prog):
                    rules.append("G8")
                cmds, open_arg = _exec_args(fam, prog)
                if open_arg:
                    rules.append("G8")
                for c in cmds:
                    if left <= 0:
                        rules.append("G8")
                        break
                    rules.extend(_rules(c, "bash", ctx, depth, left - 1, cur))
        ctx["bases"] = cur
        _track_cwd(segs, i, stack, ctx, ambiguous)
    if ctx.get("freeze") and parsed.get("redirects"):  # redirections with no segment ("> f", "{ ..; } > f")
        rules.extend(_g9s({"redirects": parsed["redirects"], "orphanBases": [bases, stack[0][1]]}, ctx))
    if kind == "pwsh":
        for body in _ps_group_texts(text):
            if left <= 0:
                rules.append("G8")
                break
            rules.extend(_rules(body, kind, ctx, depth, left - 1, bases))
    if any(s in signals for s in _SIGNAL_G8):
        rules.append("G8")
    if any((s.get("verb") or "").lower() == "git" for s in segs) and (
            "git_config_env" in signals or _git_env_risky(command)):
        rules.append("G8")  # environment that may define an alias or make git run a program
    return rules


def evaluate(command, shell, root, home, cfg_gate):
    """{"decision": "deny"|"ask"|None, "rule": rule id | None} for one Bash/PowerShell command line.

    Segment results combine as deny > ask > None; on a tie the first rule seen wins, except that a rule listed in the
    runtime key cfg_gate["prefer"] beats an earlier rule outside it (the adapter lists the rules freeze.strict or
    gate.escalateAskModes will raise to deny, so another ask such as G4 cannot hide them; 3C-04 sec.3c.01). Any
    internal error is G0 deny.
    Bodies of command substitutions ($(...), backticks, <(...), PowerShell $(...)/@(...)/(...)) and bash case arms
    run as commands, so they are evaluated like plain segments even under a non-destructive verb.
    """
    try:
        cfg = cfg_gate if isinstance(cfg_gate, dict) else {}
        depth = cfg.get("maxUnwrapDepth", 2)
        if not isinstance(depth, int) or isinstance(depth, bool):
            depth = 2
        allow = [a for a in (cfg.get("allowPaths") or []) if isinstance(a, str) and a]
        actions = cfg.get("ruleActions") if isinstance(cfg.get("ruleActions"), dict) else {}
        prefer = cfg.get("prefer")
        pref = tuple(x for x in prefer if isinstance(x, str)) if isinstance(prefer, (list, tuple)) else ()
        ctx = {"root": root if isinstance(root, str) else "", "home": home if isinstance(home, str) else "",
               "allow": allow, "act": cfg.get("act")}
        # R5 (design D-2c-04): relative targets resolve against the hook cwd when it lies strictly below root
        ctx["cwd"] = _cwd_base(cfg.get("cwd"), ctx["root"])
        ctx["wt"] = _worktree_of(ctx["cwd"], ctx["root"]) if ctx["cwd"] else None  # _cwd_base worktree
        bases0 = [ctx["cwd"]] if ctx["cwd"] else None
        ctx["freeze"] = _freeze_ctx(cfg.get("freeze"), ctx["root"])  # R6: None keeps G9s off
        rules = _rules(command, _shell_kind(shell), ctx, depth, None, bases0)
        if "G0" in rules or ctx.get("overflow"):
            return {"decision": "deny", "rule": "G0"}
        best = {"decision": None, "rule": None}
        for r in rules:
            if r is None:
                continue
            d = _action(r, actions)
            if d is None:
                continue
            if best["decision"] is None or _RANK[d] > _RANK[best["decision"]] or \
                    (d == best["decision"] and r in pref and best["rule"] not in pref):
                best = {"decision": d, "rule": r}
        return best
    except Exception:
        return {"decision": "deny", "rule": "G0"}


# ---------------------------------------------------------------- permission-mode escalation (R4, design D-2b-13)

# Rules whose "ask" may be raised to "deny" by gate.escalateAskModes. Escalation only ever strengthens a decision.
ESCALATE_RULES = ("G8", "G9s", "G1p")


def escalate(result, permission_mode, modes):
    """result with an "ask" on a rule in ESCALATE_RULES raised to "deny" when permission_mode is one of modes.

    Pure and total: anything unexpected (result not a dict, mode not a 1-32 letter ASCII word, modes not a list or
    tuple of strings) returns result unchanged, so the default modes [] keeps the 0.2.0 decision. Membership is exact
    string equality per element, never a substring test.
    """
    if not modes or not isinstance(result, dict) or result.get("decision") != "ask":
        return result
    rule = result.get("rule")
    if not isinstance(rule, str) or rule not in ESCALATE_RULES:
        return result
    if not isinstance(permission_mode, str) or re.fullmatch(r"[A-Za-z]{1,32}", permission_mode) is None:
        return result
    if not isinstance(modes, (list, tuple)):
        return result
    if not any(isinstance(m, str) and m == permission_mode for m in modes):
        return result
    out = dict(result)
    out["decision"] = "deny"
    return out
