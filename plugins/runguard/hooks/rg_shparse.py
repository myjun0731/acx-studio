"""Shell command parser for the runguard gate (design 2.10 steps 1-7, contract 2.16).

Pure: no file, time, environment or stdin access, and no rg_* imports. It knows shell grammar only; rules and path
classes live in rg_gate. parse() returns segments (one per simple command) plus fact signals:

  Segment = {"verb": str, "args": [str], "params": {str: str | bool}, "heredoc": str | None, "subst": [int],
             "verbDynamic": bool, "depth": int, "pipeFrom": int | None, "definesName": str | None}
  signals subset of {"nonascii_verb", "heredoc_interp", "definition", "depth_exceeded", "encoded", "unparsable"}

Notes for consumers
  args keep "--" verbatim, so every token after it is an operand. Redirections and their targets are dropped.
  parse_ex() returns the same plus the output redirections (segment and top-level "redirects", see its docstring).
  params is filled for PowerShell cmdlets only (Verb-Noun after alias expansion); names are lower-case full names.
  subst holds indexes into args whose token carries $(...), backticks or process substitution.
  pipeFrom is the index (into segments) of the command whose stdout feeds this one.
  depth counts wrapper unwraps (bash -c, cmd /c, powershell -Command, literal eval / Invoke-Expression).
"""
import re
import unicodedata

_NORM_META = set("\"'`#;|&$()<>{}[]\\=*?!~ \t\n")
_ZW_RE = re.compile("[​-‏‪-‮⁠-⁤﻿]")
_HEREDOC_RE = re.compile(r"<<[-~]?[ \t]*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")
_ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=")
_PS_ASSIGN_RE = re.compile(r"^(\$[A-Za-z_][\w:]*|\$\{[^}]*\})([-+*/]?=)(.*)$", re.S)
_CMDLET_RE = re.compile(r"^[a-z]+-[a-z0-9]+$")
_HERESTR_RE = re.compile(r"@(['\"])[ \t]*\r?\n")
_VAR_START = "_@*#?!$-"

_SQ = "'‘’‚‛"
_DQ = "\"“”„"

_INTERP = {"bash", "sh", "zsh", "dash", "ksh", "pwsh", "powershell", "python", "python3", "node", "perl", "ruby",
           "eval", "source", ".", "invoke-expression"}
_SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}

_BASH_KW = {"then", "do", "else", "if", "elif", "while", "until", "fi", "done", "esac", "!", "{", "}"}
_PS_KW = {"if", "elseif", "else", "while", "do", "until", "try", "catch", "finally", "foreach", "for", "switch",
          "trap", "begin", "process", "end", "!"}
_PS_DEF = {"function", "filter", "workflow"}

# wrapper -> options that take a separate value
_WRAPPERS = {
    "sudo": {"-u", "-g", "-p", "-C", "-D", "-r", "-t", "-U", "-h", "-T", "--user", "--group", "--prompt", "--chdir",
             "--role", "--type", "--other-user", "--host", "--close-from", "--command-timeout"},
    "doas": {"-u", "-C"},
    "env": {"-u", "-C", "--unset", "--chdir"},
    "nohup": set(),
    "time": {"-f", "-o", "--format", "--output"},
    "exec": {"-a"},
    "command": set(),
    "busybox": set(),
    "nice": {"-n", "--adjustment"},
    "timeout": {"-s", "-k", "--signal", "--kill-after"},
    "stdbuf": {"-i", "-o", "-e", "--input", "--output", "--error"},
    "setsid": set(),
    "ionice": {"-c", "-n", "-p", "-P", "-u", "--class", "--classdata", "--pid", "--pgid", "--uid"},
    "unbuffer": set(),
    "nocache": set(),
    "catchsegv": set(),
    "chroot": {"--userspec", "--groups"},
    "flock": {"-w", "-E", "--wait", "--timeout", "--conflict-exit-code"},
    "chrt": {"-T", "-P", "-D", "--sched-runtime", "--sched-period", "--sched-deadline"},
    "taskset": set(),
    "pkexec": {"--user"},
    "builtin": set(),
    # watch joins its operands and runs them with sh -c, so the words after its options are the command
    "watch": {"-n", "--interval", "-q", "--equexit"},
}
# Execution wrappers that run their operands as a command but are not in the transparent-wrapper table above
# (tracers, namespace / privilege / sandbox launchers): same handling, valued options listed per name.
_EXEC_WRAPPERS = {
    "strace": {"-o", "-e", "-p", "-P", "-s", "-a", "-b", "-E", "-I", "-O", "-S", "-u", "-X", "--output",
               "--signal", "--trace", "--attach", "--user", "--string-limit"},
    "ltrace": {"-o", "-e", "-p", "-a", "-A", "-D", "-F", "-l", "-n", "-s", "-u", "-w", "-x", "--output", "--library"},
    "unshare": {"-S", "-G", "-R", "-w", "--setuid", "--setgid", "--root", "--wd"},
    "nsenter": {"-t", "-S", "-G", "--target", "--setuid", "--setgid"},
    "setpriv": {"--reuid", "--regid", "--ruid", "--rgid", "--euid", "--egid", "--groups", "--inh-caps",
                "--ambient-caps", "--bounding-set", "--securebits", "--pdeathsig", "--selinux-label",
                "--apparmor-profile", "--landlock-access", "--landlock-rule", "--seccomp-filter"},
    "systemd-run": {"-p", "-u", "-M", "-H", "-E", "--property", "--unit", "--machine", "--host", "--setenv",
                    "--description", "--slice", "--uid", "--gid", "--working-directory", "--nice", "--service-type",
                    "--on-active", "--on-boot", "--on-startup", "--on-unit-active", "--on-unit-inactive",
                    "--on-calendar", "--timer-property", "--path-property", "--socket-property"},
    "firejail": set(),
    "fakeroot": {"-l", "-s", "-i", "-b", "--lib", "--faked"},
    "xvfb-run": {"-n", "-f", "-e", "-s", "-p", "--server-num", "--auth-file", "--error-file", "--server-args",
                 "--xauth-protocol"},
}
_RUNUSER_VALUED = {"-u", "--user", "-g", "--group", "-G", "--supp-group", "-s", "--shell", "-w",
                   "--whitelist-environment"}
_SCRIPT_VALUED = {"-E", "--echo", "-I", "--log-in", "-O", "--log-out", "-B", "--log-io", "-T", "--log-timing",
                  "-m", "--logging-format", "-o", "--output-limit"}
_GIT_CONFIG_ENV_RE = re.compile(r"GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)")
# wrappers that take this many positional operands before the wrapped command
_WRAPPER_POSITIONAL = {"timeout": 1, "chroot": 1, "flock": 1, "chrt": 1, "taskset": 1}

_PS_ALIAS = {"rm": "remove-item", "del": "remove-item", "erase": "remove-item", "rd": "remove-item",
             "rmdir": "remove-item", "ri": "remove-item", "iex": "invoke-expression", "iwr": "invoke-webrequest",
             "irm": "invoke-restmethod", "sal": "set-alias", "nal": "new-alias", "gci": "get-childitem",
             "dir": "get-childitem", "ls": "get-childitem"}

# cmdlet -> {param: is_switch}
_PS_COMMON = {"verbose": True, "debug": True, "whatif": True, "confirm": True, "erroraction": False,
              "warningaction": False, "informationaction": False, "errorvariable": False, "warningvariable": False,
              "informationvariable": False, "outvariable": False, "outbuffer": False, "pipelinevariable": False}
_PS_PARAMS = {
    "remove-item": {"path": False, "literalpath": False, "filter": False, "include": False, "exclude": False,
                    "recurse": True, "force": True, "credential": False, "stream": False},
    "get-childitem": {"path": False, "literalpath": False, "filter": False, "include": False, "exclude": False,
                      "recurse": True, "depth": False, "force": True, "name": True, "file": True, "directory": True,
                      "hidden": True, "readonly": True, "system": True, "attributes": False, "followsymlink": True},
    "invoke-expression": {"command": False},
    "invoke-webrequest": {"uri": False, "outfile": False, "method": False, "body": False, "headers": False,
                          "usebasicparsing": True, "infile": False, "passthru": True},
    "invoke-restmethod": {"uri": False, "outfile": False, "method": False, "body": False, "headers": False,
                          "usebasicparsing": True, "infile": False, "passthru": True},
    "set-alias": {"name": False, "value": False, "scope": False, "option": False, "description": False,
                  "force": True, "passthru": True},
    "new-alias": {"name": False, "value": False, "scope": False, "option": False, "description": False,
                  "force": True, "passthru": True},
    "format-volume": {"driveletter": False, "filesystem": False, "newfilesystemlabel": False, "force": True,
                      "full": True, "path": False, "objectid": False, "partition": False},
    "stop-computer": {"computername": False, "force": True, "credential": False},
    "restart-computer": {"computername": False, "force": True, "credential": False, "wait": True},
}
# FileSystem provider dynamic parameters: PowerShell resolves a prefix against the static parameters first, so
# "gci -r" is -Recurse although -ReadOnly shares the prefix
_PS_DYNAMIC = {"get-childitem": {"attributes", "followsymlink", "directory", "file", "hidden", "readonly", "system"}}
_PS_PALIAS = {"lp": "literalpath", "pspath": "literalpath", "ea": "erroraction", "wa": "warningaction",
              "ev": "errorvariable", "ov": "outvariable", "wi": "whatif", "cf": "confirm", "vb": "verbose",
              "db": "debug", "s": "recurse"}
_PS_SWITCH_ANY = {"recurse", "force", "whatif", "confirm", "verbose", "debug", "passthru", "usebasicparsing",
                  "nonewline", "file", "directory", "hidden", "system", "readonly", "noprofile", "noninteractive",
                  "nologo", "asjob", "wait", "full", "noclobber"}
_PS_EXE_VALUED = {"executionpolicy", "ex", "ep", "windowstyle", "w", "win", "configurationname", "config",
                  "workingdirectory", "wd", "inputformat", "inp", "if", "outputformat", "o", "of", "version", "v",
                  "psconsolefile", "settingsfile", "custompipename"}


class _Unterminated(Exception):
    """An open quote or substitution reached the end of input."""


class _W(object):
    """One shell word: unquoted value plus lexical facts."""
    __slots__ = ("v", "q", "sub", "var", "st")

    def __init__(self, v, q=False, sub=False, var=False, st=False):
        self.v, self.q, self.sub, self.var, self.st = v, q, sub, var, st


class _Seg(object):
    """Raw segment: words, the operator that preceded it, heredoc bodies, output redirections."""
    __slots__ = ("words", "op", "docs", "redirs")

    def __init__(self, op):
        self.words, self.op, self.docs, self.redirs = [], op, [], []


class _Scan(object):
    """Shared word and segment builder for the three scanners."""

    def __init__(self):
        self.segs = []
        self.cur = _Seg("")
        self.target = None  # None | "skip" (redirect target) | "doc" (here-string word)
        self.rop = None     # output redirection operator whose target is the next word (parse_ex), else None
        self._reset()

    def _reset(self):
        self.buf, self.started, self.wq, self.wsub, self.wvar = [], False, False, False, False

    def add(self, text, q=False):
        self.buf.append(text)
        self.started = True
        if q:
            self.wq = True

    def is_fd(self, extra=""):
        text = "".join(self.buf)
        return (self.started and not self.wq and not self.wsub and not self.wvar and text != ""
                and all(ch.isdigit() or ch in extra for ch in text))

    def word(self):
        if not self.started:
            return
        w = _W("".join(self.buf), self.wq, self.wsub, self.wvar)
        target, self.target = self.target, None
        rop, self.rop = self.rop, None
        if target == "doc":
            self.cur.docs.append(w.v)
        elif target == "skip":
            if rop:
                self.cur.redirs.append({"op": rop, "target": w.v})
        else:
            self.cur.words.append(w)
        self._reset()

    def skip(self, rop=None):
        """The next word is a redirection target; rop names an output operator to collect (None: drop only)."""
        self.target, self.rop = "skip", rop

    def struct(self, ch):
        self.word()
        self.cur.words.append(_W(ch, st=True))

    def seg(self, op):
        self.word()
        self.target = self.rop = None
        self.segs.append(self.cur)
        self.cur = _Seg(op)

    def done(self):
        self.seg("")
        return self.segs


def _heredoc_body(s, i, word):
    """Body lines from i up to the terminator line (^\\t*WORD\\s*$); returns (body, index after terminator)."""
    n, lines = len(s), []
    term = re.compile(r"\t*" + re.escape(word) + r"\s*")
    while i < n:
        j = s.find("\n", i)
        end = n if j < 0 else j
        line = s[i:end]
        nxt = n if j < 0 else j + 1
        if term.fullmatch(line):
            return "\n".join(lines), nxt
        lines.append(line)
        i = nxt
    return "\n".join(lines), n


# ---------------------------------------------------------------- bash

def _bash_nested(s, i, close):
    """Index just past a $( ... ), ` ... ` or ${ ... } body starting at i (close is ')', '`' or '}')."""
    n, depth, pending = len(s), 1, []
    while i < n:
        c = s[i]
        if c == "\\":
            i += 2
            continue
        if close == "`":
            if c == "`":
                return i + 1
            i += 1
            continue
        if c == "'":
            j = s.find("'", i + 1)
            if j < 0:
                raise _Unterminated()
            i = j + 1
            continue
        if c == '"':
            i = _bash_dq_end(s, i + 1)
            continue
        if c == "`":
            i = _bash_nested(s, i + 1, "`")
            continue
        if c == "$" and i + 1 < n and s[i + 1] in "({":
            i = _bash_nested(s, i + 2, ")" if s[i + 1] == "(" else "}")
            continue
        if close == "}":
            if c == "}":
                return i + 1
            i += 1
            continue
        if c == "#" and (i == 0 or s[i - 1] in " \t\n;(|&"):
            j = s.find("\n", i)
            i = n if j < 0 else j
            continue
        if c == "<" and s.startswith("<<", i) and not s.startswith("<<<", i):
            m = _HEREDOC_RE.match(s, i)
            if m:
                pending.append(m.group(2))
                i = m.end()
                continue
        if c == "\n" and pending:
            i += 1
            for word in pending:
                _, i = _heredoc_body(s, i, word)
            pending = []
            continue
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    raise _Unterminated()


def _bash_dq_end(s, i):
    """Index just past the closing double quote of a string whose body starts at i."""
    n = len(s)
    while i < n:
        c = s[i]
        if c == "\\":
            i += 2
            continue
        if c == '"':
            return i + 1
        if c == "`":
            i = _bash_nested(s, i + 1, "`")
            continue
        if c == "$" and i + 1 < n and s[i + 1] in "({":
            i = _bash_nested(s, i + 2, ")" if s[i + 1] == "(" else "}")
            continue
        i += 1
    raise _Unterminated()


def _bash_dq(sc, s, i):
    """Append a double-quoted string body (starting at i) to the current word; return the index after it."""
    n = len(s)
    sc.started = sc.wq = True
    while i < n:
        c = s[i]
        if c == '"':
            return i + 1
        if c == "\\" and i + 1 < n:
            d = s[i + 1]
            if d == "\n":
                i += 2
                continue
            if d in '$`"\\':
                sc.buf.append(d)
                i += 2
                continue
        if c == "`":
            j = _bash_nested(s, i + 1, "`")
            sc.buf.append(s[i:j])
            sc.wsub = True
            i = j
            continue
        if c == "$" and i + 1 < n:
            d = s[i + 1]
            if d in "({":
                j = _bash_nested(s, i + 2, ")" if d == "(" else "}")
                sc.buf.append(s[i:j])
                if d == "(":
                    sc.wsub = True
                else:
                    sc.wvar = True
                i = j
                continue
            if d.isalnum() or d in _VAR_START:
                sc.wvar = True
        sc.buf.append(c)
        i += 1
    raise _Unterminated()


def _scan_bash(s, quotes):
    sc, n, i, pending = _Scan(), len(s), 0, []
    while i < n:
        c = s[i]
        if c == "\n":
            sc.seg("\n")
            i += 1
            for seg, word in pending:
                body, i = _heredoc_body(s, i, word)
                seg.docs.append(body)
            pending = []
            continue
        if c in " \t\r":
            sc.word()
            i += 1
            continue
        if c == "\\":
            if i + 1 < n and s[i + 1] == "\n":
                i += 2
                continue
            if i + 1 < n:
                sc.add(s[i + 1], q=True)
            i += 2
            continue
        if c in "'\"":
            if not quotes:
                i += 1
                continue
            if c == "'":
                j = s.find("'", i + 1)
                if j < 0:
                    raise _Unterminated()
                sc.add(s[i + 1:j], q=True)
                i = j + 1
            else:
                i = _bash_dq(sc, s, i + 1)
            continue
        if c == "$" and i + 1 < n:
            d = s[i + 1]
            if d in "({":
                j = _bash_nested(s, i + 2, ")" if d == "(" else "}") if quotes else i + 2
                sc.add(s[i:j])
                if d == "(":
                    sc.wsub = True
                else:
                    sc.wvar = True
                i = j
                continue
            if d == "'" and quotes:
                i += 1
                continue
            if d.isalnum() or d in _VAR_START:
                sc.wvar = True
            sc.add("$")
            i += 1
            continue
        if c == "`":
            j = _bash_nested(s, i + 1, "`") if quotes else i + 1
            sc.add(s[i:j])
            sc.wsub = True
            i = j
            continue
        if c == "#" and not sc.started:
            j = s.find("\n", i)
            i = n if j < 0 else j
            continue
        if c == ";":
            sc.seg(";")
            i += 1
            continue
        if c == "&":
            if s.startswith("&&", i):
                sc.seg("&&")
                i += 2
            elif s.startswith("&>", i):
                sc.word()
                op = "&>>" if s.startswith("&>>", i) else "&>"
                i += len(op)
                sc.skip(op)
            else:
                sc.seg("&")
                i += 1
            continue
        if c == "|":
            if s.startswith("||", i):
                sc.seg("||")
                i += 2
            else:
                sc.seg("|")
                i += 2 if s.startswith("|&", i) else 1
            continue
        if c in "<>":
            if i + 1 < n and s[i + 1] == "(":
                j = _bash_nested(s, i + 2, ")") if quotes else i + 2
                sc.add(s[i:j])
                sc.wsub = True
                i = j
                continue
            fd = ""
            if sc.is_fd():
                fd = "".join(sc.buf)
                sc._reset()
            else:
                sc.word()
            if s.startswith("<<<", i):
                sc.target = "doc"
                i += 3
                continue
            if s.startswith("<<", i):
                m = _HEREDOC_RE.match(s, i)
                if m:
                    pending.append((sc.cur, m.group(2)))
                    i = m.end()
                    continue
                sc.skip()
                i += 2
                continue
            j = i + 1
            if j < n and s[j] in ">|&" and not (c == "<" and s[j] == "|"):
                j += 1
            op, i = s[i:j], j
            if op.endswith("&"):
                k = i
                while k < n and (s[k].isdigit() or s[k] == "-"):
                    k += 1
                if k > i:
                    i = k
                    continue
            # output: >, >>, >|, N>..., >&word (same as &>), <> (opens read-write, creates); input < and <& are not
            sc.skip(fd + op if (c == ">" or op == "<>") else None)
            continue
        if c in "()":
            if c == "(" and quotes and sc.started and "".join(sc.buf).endswith("="):
                j = _bash_nested(s, i + 1, ")")
                sc.add(s[i:j])
                i = j
                continue
            sc.struct(c)
            i += 1
            continue
        sc.add(c)
        i += 1
    for seg, _word in pending:
        seg.docs.append("")
    return sc.done()


# ---------------------------------------------------------------- PowerShell

def _ps_nested(s, i):
    """Index just past a $( ... ) / @( ... ) body starting at i."""
    n, depth = len(s), 1
    while i < n:
        c = s[i]
        if c == "`":
            i += 2
            continue
        if c in _SQ:
            i = _ps_sq_end(s, i + 1)
            continue
        if c in _DQ:
            i = _ps_dq_end(s, i + 1)
            continue
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    raise _Unterminated()


def _ps_sq_end(s, i):
    n = len(s)
    while i < n:
        if s[i] in _SQ:
            if i + 1 < n and s[i + 1] in _SQ:
                i += 2
                continue
            return i + 1
        i += 1
    raise _Unterminated()


def _ps_dq_end(s, i):
    n = len(s)
    while i < n:
        c = s[i]
        if c == "`":
            i += 2
            continue
        if c in _DQ:
            if i + 1 < n and s[i + 1] in _DQ:
                i += 2
                continue
            return i + 1
        if c == "$" and i + 1 < n and s[i + 1] == "(":
            i = _ps_nested(s, i + 2)
            continue
        i += 1
    raise _Unterminated()


def _ps_dq(sc, s, i):
    """Append a double-quoted PowerShell string body to the current word; return the index after it."""
    n = len(s)
    sc.started = sc.wq = True
    while i < n:
        c = s[i]
        if c in _DQ:
            if i + 1 < n and s[i + 1] in _DQ:
                sc.buf.append('"')
                i += 2
                continue
            return i + 1
        if c == "`" and i + 1 < n:
            sc.buf.append(s[i + 1])
            i += 2
            continue
        if c == "$" and i + 1 < n:
            d = s[i + 1]
            if d == "(":
                j = _ps_nested(s, i + 2)
                sc.buf.append(s[i:j])
                sc.wsub = True
                i = j
                continue
            if d.isalnum() or d in "_{:?^$":
                sc.wvar = True
        sc.buf.append(c)
        i += 1
    raise _Unterminated()


def _scan_pwsh(s, quotes):
    sc, n, i = _Scan(), len(s), 0
    while i < n:
        c = s[i]
        if c == "\n":
            sc.seg("\n")
            i += 1
            continue
        if c in " \t\r":
            sc.word()
            i += 1
            continue
        if c == "`":
            if i + 1 < n and s[i + 1] in "\r\n":
                i += 3 if s.startswith("\r\n", i + 1) else 2
                continue
            if i + 1 < n:
                sc.add(s[i + 1], q=True)
            i += 2
            continue
        if c == "@" and quotes:
            m = _HERESTR_RE.match(s, i)
            if m:
                closer = ("'" if m.group(1) == "'" else '"') + "@"
                start = m.end()
                k = start
                while True:
                    if s.startswith(closer, k):
                        body, i = s[start:k], k + 2
                        break
                    j = s.find("\n", k)
                    if j < 0:
                        body, i = s[start:], n
                        break
                    k = j + 1
                sc.word()
                sc.cur.docs.append(body[:-1] if body.endswith("\n") else body)
                continue
            if i + 1 < n and s[i + 1] == "(":
                j = _ps_nested(s, i + 2)
                sc.add(s[i:j])
                sc.wsub = True
                i = j
                continue
            if i + 1 < n and (s[i + 1].isalpha() or s[i + 1] == "_"):
                sc.wvar = True
        if c in _SQ or c in _DQ:
            if not quotes:
                i += 1
                continue
            if c in _SQ:
                j = _ps_sq_end(s, i + 1)
                sc.add(re.sub("[" + _SQ + "]{2}", "'", s[i + 1:j - 1]), q=True)
                i = j
            else:
                i = _ps_dq(sc, s, i + 1)
            continue
        if c == "$" and i + 1 < n:
            d = s[i + 1]
            if d == "(":
                j = _ps_nested(s, i + 2) if quotes else i + 2
                sc.add(s[i:j])
                sc.wsub = True
                i = j
                continue
            if d == "{":
                j = s.find("}", i + 2)
                j = n if j < 0 else j + 1
                sc.add(s[i:j])
                sc.wvar = True
                i = j
                continue
            if d.isalnum() or d in "_:?^$":
                sc.wvar = True
            sc.add("$")
            i += 1
            continue
        if c == "#" and not sc.started:
            j = s.find("\n", i)
            i = n if j < 0 else j
            continue
        if c == "<" and s.startswith("<#", i) and not sc.started:
            j = s.find("#>", i + 2)
            i = n if j < 0 else j + 2
            continue
        if c == ";":
            sc.seg(";")
            i += 1
            continue
        if c == "&":
            if s.startswith("&&", i):
                sc.seg("&&")
                i += 2
            elif not sc.started and not sc.cur.words:
                sc.struct("&")
                i += 1
            else:
                sc.seg("&")
                i += 1
            continue
        if c == "|":
            if s.startswith("||", i):
                sc.seg("||")
                i += 2
            else:
                sc.seg("|")
                i += 1
            continue
        if c in "{}":
            sc.seg(c)
            i += 1
            continue
        if c in "()":
            sc.struct(c)
            i += 1
            continue
        if c in "<>":
            fd = ""
            if sc.is_fd("*"):
                fd = "".join(sc.buf)
                sc._reset()
            else:
                sc.word()
            j = i + 1
            if j < n and s[j] == ">":
                j += 1
            if j < n and s[j] == "&":
                j += 1
                while j < n and s[j].isdigit():
                    j += 1
                i = j
                continue
            op, i = s[i:j], j
            sc.skip(fd + op if c == ">" else None)
            continue
        sc.add(c)
        i += 1
    return sc.done()


# ---------------------------------------------------------------- cmd.exe

def _scan_cmd(s, quotes):
    sc, n, i = _Scan(), len(s), 0
    while i < n:
        c = s[i]
        if c == "\n":
            sc.seg("\n")
            i += 1
            continue
        if c in " \t\r":
            sc.word()
            i += 1
            continue
        if c == "^":
            if i + 1 < n and s[i + 1] != "\n":
                sc.add(s[i + 1], q=True)
            i += 2
            continue
        if c == '"':
            j = s.find('"', i + 1)
            if j < 0:
                j = s.find("\n", i + 1)
                j = n if j < 0 else j
                sc.add(s[i + 1:j], q=True)
                i = j
            else:
                sc.add(s[i + 1:j], q=True)
                i = j + 1
            continue
        if c == "%":
            m = re.match(r"%[A-Za-z_][\w()]*(:[^%]*)?%", s[i:])
            if m:
                sc.add(m.group(0))
                sc.wvar = True
                i += m.end()
                continue
        if c == "&":
            if s.startswith("&&", i):
                sc.seg("&&")
                i += 2
            else:
                sc.seg("&")
                i += 1
            continue
        if c == "|":
            if s.startswith("||", i):
                sc.seg("||")
                i += 2
            else:
                sc.seg("|")
                i += 1
            continue
        if c in "()":
            sc.struct(c)
            i += 1
            continue
        if c in "<>":
            fd = ""
            if sc.is_fd():
                fd = "".join(sc.buf)
                sc._reset()
            else:
                sc.word()
            j = i + 1
            if j < n and s[j] == ">":
                j += 1
            if j < n and s[j] == "&":
                j += 1
                while j < n and s[j].isdigit():
                    j += 1
                i = j
                continue
            op, i = s[i:j], j
            sc.skip(fd + op if c == ">" else None)
            continue
        sc.add(c)
        i += 1
    return sc.done()


_SCANNERS = {"bash": _scan_bash, "pwsh": _scan_pwsh, "cmd": _scan_cmd}


# ---------------------------------------------------------------- segment normalization

def _is_struct(w, chars):
    return w.st and w.v in chars


def _skip_group(words):
    """Drop a leading ( ... ) group of structural words."""
    depth = 0
    for k, w in enumerate(words):
        if _is_struct(w, ("(",)):
            depth += 1
        elif _is_struct(w, (")",)):
            depth -= 1
            if depth == 0:
                return words[k + 1:]
    return []


def _strip_prefix(words, shell):
    """Step 4: drop group/keyword prefixes and function-definition heads. Returns (words, name, is_definition)."""
    kw = _BASH_KW if shell == "bash" else _PS_KW if shell == "pwsh" else set()
    define, is_def = None, False
    changed = True
    while words and changed:
        changed = False
        w = words[0]
        if _is_struct(w, ("(", ")")):
            k = 1     # drop the whole run at once: one slice per word made '((((…' quadratic
            while k < len(words) and _is_struct(words[k], ("(", ")")):
                k += 1
            words, changed = words[k:], True
            continue
        if w.st or w.q or w.sub or w.var:
            break
        lv = w.v if shell == "bash" else w.v.lower()
        if lv in kw:
            words, changed = words[1:], True
            if shell == "pwsh" and words:
                if _is_struct(words[0], ("(",)):
                    words = _skip_group(words)
                elif words[0].v.startswith("["):
                    words = words[1:]
            continue
        if (lv == "function" or (shell == "pwsh" and lv in _PS_DEF)) and len(words) > 1:
            define, is_def, words, changed = words[1].v, True, words[2:], True
            if words and _is_struct(words[0], ("(",)):
                words = _skip_group(words)
            continue
        if (shell != "cmd" and len(words) >= 3 and _is_struct(words[1], ("(",)) and _is_struct(words[2], (")",))
                and re.match(r"^[^\s()<>|&;$`'\"]+$", w.v)):
            define, is_def, words, changed = w.v, True, words[3:], True
            continue
    while words and (_is_struct(words[-1], (")",)) or (shell == "bash" and not words[-1].q and not words[-1].st
                                                       and words[-1].v == "}")):
        words = words[:-1]
    return words, define, is_def


def _subst_bodies(text):
    """Bodies of the $( ... ) and ` ... ` substitutions in a bash word value (arithmetic $(( ... )) excluded)."""
    out, i, n = [], 0, len(text)
    try:
        while i < n:
            c = text[i]
            if c == "\\":
                i += 2
                continue
            if c == "`":
                j = _bash_nested(text, i + 1, "`")
                out.append(text[i + 1:j - 1])
                i = j
                continue
            if c == "$" and i + 1 < n and text[i + 1] in "({":
                j = _bash_nested(text, i + 2, ")" if text[i + 1] == "(" else "}")
                body = text[i + 2:j - 1]
                if text[i + 1] == "(" and not (body.startswith("(") and body.endswith(")")):
                    out.append(body)
                i = j
                continue
            i += 1
    except _Unterminated:
        out.append(text)
    return [b for b in out if b.strip()]


def _assign_signal(v, sig):
    """A K=V prefix that defines git configuration through the environment (GIT_CONFIG_COUNT/KEY_n/VALUE_n,
    GIT_CONFIG_PARAMETERS) leaves the "git_config_env" signal: an alias defined there hides what "git <name>" runs."""
    if sig is not None and _GIT_CONFIG_ENV_RE.fullmatch(v.split("=", 1)[0].split("[", 1)[0].rstrip("+")):
        _add(sig, "git_config_env")


def _joined(words):
    """One word holding words joined by spaces (the text a wrapper hands to sh -c)."""
    return _W(" ".join(w.v for w in words), any(w.q for w in words), any(w.sub for w in words),
              any(w.var for w in words))


def _strip_wrappers(words, nested=None, sig=None):
    """Step 5 (bash): drop K=V prefixes and sudo/env/nohup/... wrappers with their options.

    An assignment whose value carries a substitution is dropped too (design 2.10 step 8: a substitution outside the
    verb is not opaque); the substitution bodies are appended to nested so the caller evaluates them as commands.
    sig (a signal list) receives "git_config_env" when a dropped assignment configures git through the environment.
    Wrappers that run a shell command string (su / runuser -c, sg, script -c, watch without -x) become sh -c CMD so
    the caller's sh -c unwrapping parses the string.
    """
    if nested is None:
        nested = []
    while words:
        w = words[0]
        if w.st:
            break
        if _ASSIGN_RE.match(w.v):
            if w.sub:
                nested.extend(_subst_bodies(w.v))
            _assign_signal(w.v, sig)
            words = words[1:]
            continue
        if w.sub or w.var:
            break
        name = _verb_name(w.v, "bash")
        if name == "runuser" and _runuser_exec(words[1:]) is not None:
            # runuser -u USER [opts] [--] CMD ARGS execs CMD directly: continue with CMD as the verb
            words = _runuser_exec(words[1:])
            continue
        if name in ("su", "runuser"):
            # su [opts] [user] -c CMD runs CMD through the target user's shell: hand it to the sh -c unwrapping
            body = _su_command(words[1:])
            if body is None:
                break
            words = [_W("sh"), _W("-c"), body]
            break
        if name == "sg":
            # sg [-] GROUP [-c] CMD runs CMD with /bin/sh -c
            rest = words[1:]
            if rest and rest[0].v == "-" and not rest[0].st:
                rest = rest[1:]
            rest = rest[1:]
            if rest and rest[0].v == "-c" and not rest[0].st:
                rest = rest[1:2]
            if not rest or any(x.st for x in rest):
                break
            words = [_W("sh"), _W("-c"), _joined(rest)]
            break
        if name == "script":
            body = _script_command(words[1:])
            if body is None:
                break
            words = [_W("sh"), _W("-c"), body]
            break
        if name not in _WRAPPERS and name not in _EXEC_WRAPPERS:
            break
        valued = _WRAPPERS[name] if name in _WRAPPERS else _EXEC_WRAPPERS[name]
        words = words[1:]
        direct = False  # watch -x / --exec runs the operands without sh -c
        while words:
            a = words[0].v
            if a == "--":
                words = words[1:]
                break
            if name == "env" and _ASSIGN_RE.match(a):
                if words[0].sub:
                    nested.extend(_subst_bodies(a))
                _assign_signal(a, sig)
                words = words[1:]
                continue
            if name == "watch" and not words[0].st and (a == "--exec" or (
                    a.startswith("-") and not a.startswith("--") and a not in valued and "x" in a[1:])):
                direct = True
            if name == "env" and (a in ("-S", "--split-string") or a.startswith("--split-string=")):
                text = a.partition("=")[2] if a.startswith("--split-string=") else (
                    words[1].v if len(words) > 1 else "")
                rest = words[1:] if a.startswith("--split-string=") else words[2:]
                words = [_W(t) for t in text.split()] + rest
                break
            if a.startswith("-") and len(a) > 1 and not words[0].st:
                words = words[2:] if a in valued else words[1:]
                continue
            break
        if name == "watch" and not direct and words:
            # watch joins its operands with spaces and runs the result with sh -c ("watch 'rm -rf x; ls'"). One
            # operand is that command string; with several, the words stay the command (as before) and the joined
            # line is also handed to the caller as a nested command, so neither reading is missed.
            if any(x.st for x in words):
                break
            if len(words) == 1:
                words = [_W("sh"), _W("-c"), words[0]]
                break
            nested.append(_joined(words).v)
        skip = _WRAPPER_POSITIONAL.get(name, 0)
        if skip and len(words) > skip:
            words = words[skip:]
        if name == "flock" and words and words[0].v in ("-c", "--command"):
            # flock FILE -c 'command' runs the string through sh -c: hand it to the regular sh -c unwrapping so the
            # body is parsed with the full parser (never a plain whitespace split)
            words = [_W("sh"), _W("-c")] + words[1:]
    return words


_SU_VALUED = {"-s", "--shell", "-g", "--group", "-G", "--supp-group", "-w", "--whitelist-environment"}


def _runuser_exec(words):
    """runuser -u USER [opts] [--] CMD ARGS: the words from CMD on, or None when runuser has no -u / --user (then it
    behaves like su) or carries -c (a shell command string, handled like su)."""
    k, user = 0, False
    while k < len(words):
        w = words[k]
        a = w.v
        if w.st:
            return None
        if a == "--":
            k += 1
            break
        if not a.startswith("-") or a == "-":
            break
        if a in ("-c", "--command") or a.startswith("--command=") or (
                not a.startswith("--") and a not in _RUNUSER_VALUED and "c" in a[1:]):
            return None
        if a in ("-u", "--user") or a.startswith("--user="):
            user = True
        k += 2 if a in _RUNUSER_VALUED else 1
    return words[k:] if user and k < len(words) else None


def _script_command(words):
    """The -c / --command word of script's arguments (a _W), or None when script starts an interactive shell."""
    k = 0
    while k < len(words):
        w = words[k]
        a = w.v
        if w.st:
            return None
        if a in ("-c", "--command"):
            return words[k + 1] if k + 1 < len(words) else None
        if a.startswith("--command="):
            return _W(a.partition("=")[2], w.q, w.sub, w.var)
        if a in _SCRIPT_VALUED:
            k += 2
            continue
        if a.startswith("-") and not a.startswith("--") and "c" in a[1:]:
            rest = a[a.index("c", 1) + 1:]
            if rest:
                return _W(rest, w.q, w.sub, w.var)
            return words[k + 1] if k + 1 < len(words) else None
        k += 1
    return None


def _su_command(words):
    """The -c / --command word of su's arguments (a _W), or None when su starts an interactive shell."""
    k = 0
    while k < len(words):
        w = words[k]
        a = w.v
        if w.st:
            return None
        if a in ("-c", "--command"):
            return words[k + 1] if k + 1 < len(words) else None
        if a.startswith("--command="):
            return _W(a.partition("=")[2], w.q, w.sub, w.var)
        if a in _SU_VALUED:
            k += 2
            continue
        if a.startswith("-") and not a.startswith("--") and "c" in a[1:]:
            rest = a[a.index("c", 1) + 1:]
            if rest:
                return _W(rest, w.q, w.sub, w.var)
            return words[k + 1] if k + 1 < len(words) else None
        k += 1
    return None


def _cmd_switch(a):
    """A cmd.exe switch with the leading slashes folded: Git Bash (MSYS) turns "/c" into a path, so a command that
    really runs from the Bash tool spells it "//c". Anything that is not a one-letter switch is returned as is."""
    if a.startswith("//"):
        folded = "/" + a.lstrip("/")
        if re.match(r"^/[A-Za-z](:.*)?$", folded):
            return folded
    return a


def _strip_ps_assign(words):
    """Drop a leading PowerShell assignment ($x = ..., $x=...)."""
    if not words or words[0].st:
        return words
    m = _PS_ASSIGN_RE.match(words[0].v)
    if not m:
        return words
    if m.group(3):
        rest = m.group(3)
        return [_W(rest, sub="$(" in rest, var="$" in rest)] + words[1:]
    return words[1:]


def _ps_assign_split(words):
    """PowerShell: `$x = cmd` arrives as [$x, =, cmd]; drop the target and operator."""
    if len(words) >= 2 and not words[0].st and re.match(r"^(\$[A-Za-z_][\w:]*|\$\{[^}]*\})$", words[0].v) and \
            words[1].v in ("=", "+=", "-=", "*=", "/=") and not words[1].q:
        return words[2:]
    return _strip_ps_assign(words)


def _verb_name(v, shell):
    """Step 5: basename and .exe removal; lower case outside bash."""
    if "/" in v or "\\" in v:
        base = re.split(r"[\\/]", v)[-1]
        v = base or v
    if len(v) > 4 and v.lower().endswith(".exe"):
        v = v[:-4]
    return v if shell == "bash" else v.lower()


def _ps_bool(val):
    low = val.lower()
    if low in ("$true", "true", "1"):
        return True
    if low in ("$false", "false", "0"):
        return False
    return val


def _is_param(w):
    v = w.v
    return not w.st and len(v) > 1 and v[0] == "-" and (v[1].isalpha() or v[1] == "_")


def _ps_params(verb, words):
    """Step 7: split cmdlet parameters (prefix-expanded, -Name:Value aware) from positional words."""
    if not _CMDLET_RE.match(verb):
        return {}, words
    table = dict(_PS_COMMON)
    table.update(_PS_PARAMS.get(verb, {}))
    params, pos, k = {}, [], 0
    while k < len(words):
        w = words[k]
        if not _is_param(w):
            pos.append(w)
            k += 1
            continue
        raw, sep, val = w.v[1:].partition(":")
        name = raw.lower()
        if name in table:
            pass
        elif name in _PS_PALIAS and _PS_PALIAS[name] in table:
            name = _PS_PALIAS[name]
        else:
            cands = [p for p in table if p.startswith(name)]
            if len(cands) > 1:
                static = [p for p in cands if p not in _PS_DYNAMIC.get(verb, ())]
                cands = static if len(static) == 1 else cands
            if len(cands) == 1:
                name = cands[0]
        switch = table.get(name, name in _PS_SWITCH_ANY)
        if sep:
            params[name] = _ps_bool(val) if switch else val
        elif switch:
            params[name] = True
        elif k + 1 < len(words) and not _is_param(words[k + 1]) and not words[k + 1].st:
            params[name] = words[k + 1].v
            k += 1
        else:
            params[name] = True
        k += 1
    return params, pos


def _is_interp(verb):
    return verb in _INTERP or re.match(r"^python[0-9.]*$", verb) is not None


def _literal(words):
    return all(not (w.sub or w.var or w.st) for w in words)


def _unwrap(verb, argw, params, shell, sig):
    """Step 6: return (inner command, inner shell) for bash -c / cmd /c / powershell -Command / literal eval."""
    if verb in _SHELLS:
        k = 0
        while k < len(argw):
            a = argw[k].v
            if a == "--" or a in ("-", "+") or not a.startswith(("-", "+")):
                return None
            if a in ("-o", "+o", "-O", "+O", "--rcfile", "--init-file"):
                k += 2
                continue
            if not a.startswith("--") and "c" in a[1:]:
                return (argw[k + 1].v, "bash") if k + 1 < len(argw) else None
            k += 1
        return None
    if verb == "cmd":
        for k, w in enumerate(argw):
            a = _cmd_switch(w.v).lower()
            if a in ("/c", "/k", "/r"):
                rest = argw[k + 1:]
                return (" ".join(x.v for x in rest), "cmd") if rest else None
            if not a.startswith("/"):
                return None
        return None
    if verb in ("powershell", "pwsh"):
        k = 0
        while k < len(argw):
            a = argw[k].v
            if a.startswith("-") and len(a) > 1:
                name = a.lstrip("-").split(":")[0].lower()
                if name in ("e", "ec") or (len(name) >= 2 and "encodedcommand".startswith(name)):
                    _add(sig, "encoded")
                    return None
                if name and "command".startswith(name):
                    rest = argw[k + 1:]
                    return (" ".join(w.v for w in rest), "pwsh") if rest else None
                if name in ("file", "f"):
                    return None
                k += 2 if name in _PS_EXE_VALUED else 1
                continue
            return (" ".join(w.v for w in argw[k:]), "pwsh")
        return None
    if verb == "eval" and argw and _literal(argw):
        return (" ".join(w.v for w in argw), "bash")
    if verb == "invoke-expression":
        text = params.get("command")
        if isinstance(text, str):
            return (text, "pwsh") if "$" not in text else None
        if argw and _literal(argw):
            return (" ".join(w.v for w in argw), "pwsh")
    return None


def _add(sig, name):
    if name not in sig:
        sig.append(name)


def _parse_into(text, shell, depth, max_depth, out, sig, orphans):
    scan = _SCANNERS[shell]
    try:
        raws = scan(text, True)
    except _Unterminated:
        raws = scan(text, False)
    for k, r in enumerate(raws):
        if r.docs and not r.words and k + 1 < len(raws) and raws[k + 1].op == "|":
            raws[k + 1].docs[:0] = r.docs
            r.docs = []
    prev_idx, carry = None, None
    for r in raws:
        piped = r.op == "|"
        words, define, is_def = _strip_prefix(r.words, shell)
        if is_def:
            _add(sig, "definition")
            carry = define
        assign_subs = []
        if shell == "bash":
            words = _strip_wrappers(words, assign_subs, sig)
        elif shell == "pwsh":
            words = _ps_assign_split(words)
        for body in assign_subs:
            if depth >= max_depth:
                _add(sig, "depth_exceeded")
                break
            _parse_into(body, shell, depth + 1, max_depth, out, sig, orphans)
        if not words:
            orphans.extend(r.redirs)
            if not r.words:
                prev_idx = None
            continue
        call = False
        if shell == "pwsh" and len(words) > 1 and words[0].v in ("&", ".") and not words[0].q:
            words, call = words[1:], True
        vw, argw = words[0], words[1:]
        dynamic = vw.sub or vw.var
        if shell == "pwsh" and not call:
            dynamic = False
        verb = vw.v if (dynamic or vw.var or vw.sub) else _verb_name(vw.v, shell)
        if shell == "pwsh" and not dynamic and not re.search(r"[\\/.]", vw.v):
            verb = _PS_ALIAS.get(verb, verb)
        if any(ord(ch) > 127 for ch in verb):
            _add(sig, "nonascii_verb")
        params = {}
        if shell == "pwsh" and not dynamic:
            params, argw = _ps_params(verb, argw)
        seg = {"verb": verb, "args": [w.v for w in argw], "params": params,
               "heredoc": "\n".join(r.docs) if r.docs else None,
               "subst": [k for k, w in enumerate(argw) if w.sub], "verbDynamic": bool(dynamic), "depth": depth,
               "pipeFrom": prev_idx if piped else None, "definesName": carry, "redirects": list(r.redirs)}
        carry = None
        idx = len(out)
        out.append(seg)
        prev_idx = idx
        lv = verb.lower()
        if not dynamic and lv in ("alias", "set-alias", "new-alias"):
            _add(sig, "definition")
            name = params.get("name") if isinstance(params.get("name"), str) else None
            if name is None and argw:
                name = argw[0].v.split("=", 1)[0]
            seg["definesName"] = seg["definesName"] or name
        if not dynamic and _is_interp(lv):
            src = out[seg["pipeFrom"]] if seg["pipeFrom"] is not None else None
            if seg["heredoc"] is not None or (src is not None and src["heredoc"] is not None):
                _add(sig, "heredoc_interp")
        if dynamic:
            continue
        inner = _unwrap(lv, argw, params, shell, sig)
        if inner is None:
            continue
        if depth >= max_depth:
            _add(sig, "depth_exceeded")
            continue
        _parse_into(inner[0], inner[1], depth + 1, max_depth, out, sig, orphans)


def parse_ex(command, shell, max_depth):
    """parse() plus the output redirections (design 2c D-2c-09; the freeze shell check reads them).

    Every segment gets "redirects": [{"op": str, "target": str}] in source order, and the result gets a top-level
    "redirects" list for redirections whose raw segment produced no segment (a bare "> f", "{ ...; } > f",
    "X=1 > f"). Collected operators: bash >, >>, >|, &>, &>>, N>, N>>, >&word, <> / PowerShell >, >>, *>, N> /
    cmd >, >>, N> (op keeps the fd prefix, e.g. "2>"). Not collected: input <, here-docs and here-strings, fd
    duplication >&N, N>&M, >&-. target is the word after quote removal. parse() is this result without the
    "redirects" keys, so both share one implementation.
    """
    bad = {"segments": [], "signals": ["unparsable"], "redirects": []}
    if not isinstance(command, str):
        return bad
    try:
        command.encode("utf-8")
    except UnicodeError:
        return bad
    text = _ZW_RE.sub("", unicodedata.normalize("NFKC", command))
    if not text.strip():
        return bad
    # The shell runs the original text. If normalization turned a character into shell syntax (quotes, separators,
    # comment, substitution), the parsed structure could differ from what runs, so report it for G8.
    meta_from_norm = any(c != unicodedata.normalize("NFKC", c) and
                         any(m in _NORM_META for m in unicodedata.normalize("NFKC", c))
                         for c in command if ord(c) > 127)
    try:
        limit = int(max_depth)
    except (TypeError, ValueError):
        limit = 2
    sh = "pwsh" if str(shell).lower() in ("pwsh", "powershell") else "bash"
    out, sig, orphans = [], [], []
    _parse_into(text, sh, 0, limit, out, sig, orphans)
    if meta_from_norm:
        _add(sig, "normalized_meta")
    return {"segments": out, "signals": sig, "redirects": orphans}


def parse(command, shell, max_depth):
    """Parse a Bash or PowerShell command line into segments and fact signals (design 2.10 steps 1-7).

    shell is "bash" or "pwsh" ("powershell" is accepted). max_depth bounds wrapper unwrapping; a wrapper at that depth
    adds "depth_exceeded" instead of being unwrapped. "unparsable" is reported only for empty or undecodable input;
    unbalanced quotes fall back to a whitespace split with quote characters removed.
    """
    res = parse_ex(command, shell, max_depth)
    res.pop("redirects", None)
    for seg in res["segments"]:
        seg.pop("redirects", None)
    return res
