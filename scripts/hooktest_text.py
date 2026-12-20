#!/usr/bin/env python
"""Text kinds for the hook test harness (scripts/test_hooks.py): grep, ast, dag.

Loaded by test_hooks.py through KINDS (loader contract: KINDS[name](case, ctx) -> (passed, failure description)).
SELF_TEST holds a passing and a must-fail case per kind for `--self-test --kinds text`. Python stdlib only.

Paths
  `files` (grep, ast) is a repo-relative glob, an absolute path or a token path (<ROOT> <TMP> <REPO> ...), or a list of
  them. `file` (dag) is one such path. A glob that matches no file fails the case (never a silent pass).

Markdown scope
  `section` is a regex searched in heading lines (outside fenced code). It must match exactly one heading; the scope is
  the body after that heading up to the next heading of the same or a higher level. Without `section` the scope is the
  whole file. Table rows are lines starting with `|` outside fenced code, minus the header row (the row right before a
  `|---|` separator) and separators. Cells split on `|` except `\\|` and pipes inside closed `code` spans. Column
  indexes are 0-based; negative indexes count from the end (-1 = last column).

grep  fields: files, section, pattern (a regex or a list of regexes), flags ("i" = ignore case)
  expect:
    count | min | max           lines in scope matching the pattern (each pattern separately when a list)
    each: n                     every file has >= n matching lines (each pattern)
    each: {min, blockRegex}     the scope is cut into blocks at lines matching blockRegex (text before the first one is
                                not a block); every block has >= min lines matching each pattern
    eachCount: {pattern, section?}  number of blocks == lines matching this pattern (in `section`, default the scope);
                                blockRegex defaults to this pattern
    rowsAll: {col: regex}       every table row (rows matching the pattern when given) has a cell matching the regex
    cells: [{row, col, regex}]  exactly one table row whose first cell matches `row`; its cell `col` matches `regex`
    rowsExact: n                number of table rows (rows matching the pattern when given)
    distinctCol: col            values of that column differ across those rows
    hangulRatioMin: r           Hangul syllables / (Hangul syllables + ASCII letters) in the scope prose (fenced code
                                and inline code spans removed) >= r
    untaggedMax: n + tagRegex, codeRefRegex, inheritRegex
                                statement tags: every `- ` item line and table row in the scope passes when tagRegex or
                                codeRefRegex matches it, when a standalone line fully matching inheritRegex appears
                                earlier in the scope, or when it is a head item whose sub-items all pass. Failing
                                lines <= n; failures are listed as L<line>
ast   fields: files, rule, value
    imports_within   value = allowed module names; every import (module or a dotted child of it) is in the list
    no_calls         value = dotted names; no call to the name or to anything under it (aliases resolved)
    no_hangul_comments  no Hangul in # comments or docstrings
    no_string        value = text or list; no string or bytes literal contains it
    no_write_ops     no write-mode open (w a x +, or a non-literal mode), no os.write/replace/rename/renames/remove/
                     unlink/mkdir/makedirs/truncate/ftruncate/rmdir/removedirs/symlink/link, no os.open with write
                     flags, no shutil.* call, no .write_text/.write_bytes call
    no_attrs         value = dotted names (e.g. os.environ); no reference to them (aliases resolved)
  expect: {} or {"violations": n} (at most n violations, default 0; every violation is listed as <file>:<line>)
dag   fields: edges ([[from, to], ...]) or file + section + rowRegex (group1 = node, group2 = predecessor text) +
      refRegex (predecessor ids found in group2); file + section also scope nodesEqualCount and nodesInFile
  expect:
    acyclic: true          no cycle (a found cycle is printed); in file mode a predecessor that is not a row fails too
    nodesMin: n            at least n nodes
    nodesEqualCount: {section, pattern}   number of row nodes (or all nodes) == lines matching pattern in that section
                                          of `file`
    nodesInFile: true | [names] | {name: regex}   the node names (or regexes) appear in the file scope

Meta check (any text kind): case field `failRegex` turns the case into "the comparison must fail and its failure
description must match this regex". It proves a check fails for the right reason (TC-44).
"""
import ast, glob, io, os, re, tokenize
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
HANGUL = re.compile("[\uac00-\ud7a3]")
FENCE = re.compile(r"^\s*(```|~~~)")
HEADING = re.compile(r"^(#{1,6})\s")
SEPARATOR = re.compile(r"^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$")
GREP_EXPECT = {"count", "min", "max", "each", "eachCount", "rowsAll", "cells", "rowsExact", "distinctCol",
               "hangulRatioMin", "untaggedMax", "tagRegex", "codeRefRegex", "inheritRegex"}
DAG_EXPECT = {"acyclic", "nodesMin", "nodesEqualCount", "nodesInFile"}
AST_RULES = ("imports_within", "no_calls", "no_hangul_comments", "no_string", "no_write_ops", "no_attrs")
OS_WRITE = {"write", "replace", "rename", "renames", "remove", "unlink", "mkdir", "makedirs", "truncate", "ftruncate",
            "rmdir", "removedirs", "symlink", "link"}
OS_WRITE_FLAGS = {"O_WRONLY", "O_RDWR", "O_CREAT", "O_APPEND", "O_TRUNC"}
MAX_LISTED = 12


class CaseError(Exception):
    """A malformed case or unreadable input: reported as a failure, never as a pass."""


# ---------------------------------------------------------------- files

def _as_list(v):
    if v is None:
        return []
    return [v] if isinstance(v, str) else list(v)


def resolve_files(spec, ctx):
    pats = _as_list(spec)
    if not pats:
        raise CaseError("needs 'files'")
    out = []
    for p in pats:
        p = ctx["subst"](str(p))
        full = p if os.path.isabs(p) else os.path.join(ctx["repo"], p)
        hits = sorted(h for h in glob.glob(full, recursive=True)
                      if os.path.isfile(h) and "__pycache__" not in Path(h).parts)
        if not hits:
            raise CaseError(f"no file matches {p}")
        out += [h for h in hits if h not in out]
    return out


def rel(path, ctx):
    for base in (ctx.get("root"), ctx.get("repo")):
        if base and os.path.abspath(path).startswith(os.path.abspath(base) + os.sep):
            return os.path.relpath(path, base).replace(os.sep, "/")
    return Path(path).name


def read_lines(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read().splitlines()
    except (OSError, UnicodeDecodeError) as e:
        raise CaseError(f"cannot read {Path(path).name}: {e}")


def compile_re(rx, what, flags=0):
    try:
        return re.compile(rx, flags)
    except (re.error, TypeError) as e:
        raise CaseError(f"bad regex in {what}: {e}")


# ---------------------------------------------------------------- markdown model

def fenced_mask(lines):
    """mask[i] is True when line i is a fence line or inside a fenced code block."""
    mask, inside = [], False
    for ln in lines:
        if FENCE.match(ln):
            mask.append(True)
            inside = not inside
        else:
            mask.append(inside)
    return mask


def scope(lines, section):
    """[(1-based line number, text, fenced)] of the section body (whole file without a section)."""
    mask = fenced_mask(lines)
    if not section:
        return [(i + 1, ln, mask[i]) for i, ln in enumerate(lines)]
    rx = compile_re(section, "section")
    heads = [i for i, ln in enumerate(lines) if not mask[i] and HEADING.match(ln) and rx.search(ln)]
    if len(heads) != 1:
        raise CaseError(f"section {section!r} matches {len(heads)} headings (need exactly 1)")
    start = heads[0]
    level = len(HEADING.match(lines[start]).group(1))
    out = []
    for i in range(start + 1, len(lines)):
        m = HEADING.match(lines[i]) if not mask[i] else None
        if m and len(m.group(1)) <= level:
            break
        out.append((i + 1, lines[i], mask[i]))
    return out


def split_cells(line):
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|") and not s.endswith("\\|"):
        s = s[:-1]

    def split(respect_code):
        cells, cur, code, i = [], [], False, 0
        while i < len(s):
            c = s[i]
            if c == "\\" and i + 1 < len(s) and s[i + 1] == "|":
                cur.append("|")
                i += 2
                continue
            if c == "`" and respect_code:
                code = not code
            if c == "|" and not code:
                cells.append("".join(cur).strip())
                cur = []
            else:
                cur.append(c)
            i += 1
        cells.append("".join(cur).strip())
        return cells, code

    cells, open_code = split(True)
    if open_code:  # unbalanced backticks: plain split
        cells, _ = split(False)
    return cells


def table_rows(sc):
    """[(line number, raw line, cells)] of data rows in the scope."""
    rows = [(n, t) for n, t, fz in sc if not fz and t.lstrip().startswith("|")]
    out = []
    for k, (n, t) in enumerate(rows):
        if SEPARATOR.match(t.strip()):
            continue
        nxt = rows[k + 1] if k + 1 < len(rows) else None
        if nxt and nxt[0] == n + 1 and SEPARATOR.match(nxt[1].strip()):
            continue  # header row
        out.append((n, t, split_cells(t)))
    return out


def cell(cells, col):
    try:
        return cells[int(col)]
    except (IndexError, ValueError):
        return None


def prose_ratio(sc):
    text = "\n".join(re.sub(r"`[^`]*`", "", t) for _, t, fz in sc if not fz)
    h = len(HANGUL.findall(text))
    a = len(re.findall(r"[A-Za-z]", text))
    return (h / (h + a)) if (h + a) else 0.0


def untagged(sc, tag_rx, code_rx, inherit_rx):
    """Line numbers of statements without a tag (see the module docstring)."""
    items, inherited = [], False
    for n, t, fz in sc:
        if fz:
            continue
        if inherit_rx is not None and inherit_rx.fullmatch(t.strip()):
            inherited = True
            continue
        m = re.match(r"^(\s*)- ", t)
        if m:
            items.append({"n": n, "t": t, "indent": len(m.group(1).expandtabs(4)), "inh": inherited})
        elif t.lstrip().startswith("|") and not SEPARATOR.match(t.strip()):
            items.append({"n": n, "t": t, "indent": None, "inh": inherited, "row": True})
    # drop table header rows (row followed by a separator line)
    sep_lines = {n for n, t, fz in sc if not fz and t.lstrip().startswith("|") and SEPARATOR.match(t.strip())}
    items = [it for it in items if not (it.get("row") and it["n"] + 1 in sep_lines)]

    def direct(it):
        if it["inh"]:
            return True
        return any(rx is not None and rx.search(it["t"]) for rx in (tag_rx, code_rx))

    passed = {}
    for k in range(len(items) - 1, -1, -1):
        it = items[k]
        ok = direct(it)
        if not ok and it["indent"] is not None:
            kids = []
            for j in range(k + 1, len(items)):
                o = items[j]
                if o["indent"] is None or o["indent"] <= it["indent"]:
                    break
                kids.append(j)
            ok = bool(kids) and all(passed[j] for j in kids)
        passed[k] = ok
    return [items[k]["n"] for k in range(len(items)) if not passed[k]]


# ---------------------------------------------------------------- grep

def _patterns(case):
    flags = re.I if "i" in str(case.get("flags") or "") else 0
    return [compile_re(p, "pattern", flags) for p in _as_list(case.get("pattern"))]


def _count(lines_text, rx):
    return sum(1 for t in lines_text if rx.search(t))


def _blocks(sc, block_rx):
    blocks, cur = [], None
    for n, t, fz in sc:
        if block_rx.search(t):
            cur = {"n": n, "lines": []}
            blocks.append(cur)
        elif cur is not None:
            cur["lines"].append(t)
    return blocks


def kind_grep(case, ctx):
    expect = case.get("expect") or {}
    unknown = set(expect) - GREP_EXPECT
    if unknown:
        return (False, f"unknown expect keys {sorted(unknown)}")
    if not expect:
        return (False, "grep needs an expect")
    files = resolve_files(case.get("files"), ctx)
    pats = _patterns(case)
    errs = []
    scopes = {f: scope(read_lines(f), case.get("section")) for f in files}
    all_text = [t for f in files for _, t, _ in scopes[f]]

    def need_pats(key):
        if not pats:
            raise CaseError(f"{key} needs 'pattern'")

    for key in ("count", "min", "max"):
        if key in expect:
            need_pats(key)
            for rx in pats:
                n = _count(all_text, rx)
                want = expect[key]
                bad = (n != want) if key == "count" else (n < want) if key == "min" else (n > want)
                if bad:
                    errs.append(f"{key}: /{rx.pattern}/ {n} lines, expected {'' if key == 'count' else key + ' '}{want}")

    if "each" in expect:
        need_pats("each")
        spec = expect["each"]
        if isinstance(spec, dict):
            mn = spec.get("min", 1)
            brx = spec.get("blockRegex") or (expect.get("eachCount") or {}).get("pattern")
            if not brx:
                raise CaseError("each needs blockRegex (or eachCount.pattern)")
            brx = compile_re(brx, "each.blockRegex")
            blocks = [(f, b) for f in files for b in _blocks(scopes[f], brx)]
            if not blocks:
                errs.append(f"each: no block matches /{brx.pattern}/")
            for f, b in blocks:
                for rx in pats:
                    n = _count(b["lines"], rx)
                    if n < mn:
                        errs.append(f"each: block at {rel(f, ctx)}:L{b['n']} has {n} lines of /{rx.pattern}/ (< {mn})")
            if "eachCount" in expect:
                ec = expect["eachCount"] or {}
                crx = compile_re(ec.get("pattern"), "eachCount.pattern")
                want = 0
                for f in files:
                    sc2 = scope(read_lines(f), ec["section"]) if ec.get("section") else scopes[f]
                    want += _count([t for _, t, _ in sc2], crx)
                if len(blocks) != want:
                    errs.append(f"eachCount: {len(blocks)} blocks != {want} lines of /{crx.pattern}/")
        else:
            for f in files:
                for rx in pats:
                    n = _count([t for _, t, _ in scopes[f]], rx)
                    if n < int(spec):
                        errs.append(f"each: {rel(f, ctx)} has {n} lines of /{rx.pattern}/ (< {spec})")
    elif "eachCount" in expect:
        raise CaseError("eachCount needs each: {min, blockRegex}")

    table_keys = {"rowsAll", "cells", "rowsExact", "distinctCol"} & set(expect)
    if table_keys:
        rows = []
        for f in files:
            for n, t, cells in table_rows(scopes[f]):
                if not pats or any(rx.search(t) for rx in pats):
                    rows.append((f, n, cells))
        if "rowsExact" in expect and len(rows) != expect["rowsExact"]:
            errs.append(f"rowsExact: {len(rows)} rows, expected {expect['rowsExact']}")
        if "rowsAll" in expect:
            if not rows:
                errs.append("rowsAll: no table rows in scope")
            for col, rx in (expect["rowsAll"] or {}).items():
                crx = compile_re(rx, f"rowsAll[{col}]")
                for f, n, cells in rows:
                    v = cell(cells, col)
                    if v is None or not crx.search(v):
                        errs.append(f"rowsAll[{col}]: {rel(f, ctx)}:L{n} cell {v!r} !~ /{rx}/")
        for spec in expect.get("cells") or []:
            rrx = compile_re(spec.get("row"), "cells.row")
            hit = [(f, n, c) for f, n, c in rows if c and rrx.search(c[0])]
            if len(hit) != 1:
                errs.append(f"cells: row /{spec.get('row')}/ matches {len(hit)} rows (need exactly 1)")
                continue
            f, n, cells = hit[0]
            v = cell(cells, spec.get("col"))
            if v is None or not compile_re(spec.get("regex"), "cells.regex").search(v):
                errs.append(f"cells: {rel(f, ctx)}:L{n} col {spec.get('col')} {v!r} !~ /{spec.get('regex')}/")
        if "distinctCol" in expect:
            seen = {}
            for f, n, cells in rows:
                v = cell(cells, expect["distinctCol"])
                if v is None:
                    errs.append(f"distinctCol: {rel(f, ctx)}:L{n} has no column {expect['distinctCol']}")
                elif v in seen:
                    errs.append(f"distinctCol: {v!r} at L{seen[v]} and L{n}")
                else:
                    seen[v] = n

    if "hangulRatioMin" in expect:
        for f in files:
            r = prose_ratio(scopes[f])
            if r < float(expect["hangulRatioMin"]):
                errs.append(f"hangulRatioMin: {rel(f, ctx)} {r:.3f} < {expect['hangulRatioMin']}")

    if "untaggedMax" in expect:
        tag = compile_re(expect["tagRegex"], "tagRegex") if expect.get("tagRegex") else None
        code = compile_re(expect["codeRefRegex"], "codeRefRegex") if expect.get("codeRefRegex") else None
        inh = compile_re(expect["inheritRegex"], "inheritRegex") if expect.get("inheritRegex") else None
        if tag is None and code is None:
            raise CaseError("untaggedMax needs tagRegex or codeRefRegex")
        for f in files:
            bad = untagged(scopes[f], tag, code, inh)
            if len(bad) > int(expect["untaggedMax"]):
                errs.append(f"untaggedMax: {rel(f, ctx)} {len(bad)} untagged > {expect['untaggedMax']}: "
                            + " ".join(f"L{n}" for n in bad))
    elif any(k in expect for k in ("tagRegex", "codeRefRegex", "inheritRegex")):
        raise CaseError("tagRegex/codeRefRegex/inheritRegex need untaggedMax")
    return errs


# ---------------------------------------------------------------- ast

class _Names:
    """Alias map from import statements: local name -> dotted module path."""

    def __init__(self, tree):
        self.alias = {}
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for a in node.names:
                    if a.asname:
                        self.alias[a.asname] = a.name
                    else:
                        top = a.name.split(".")[0]
                        self.alias.setdefault(top, top)
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                for a in node.names:
                    if a.name != "*":
                        self.alias[a.asname or a.name] = f"{node.module}.{a.name}"

    def dotted(self, node):
        parts = []
        while isinstance(node, ast.Attribute):
            parts.append(node.attr)
            node = node.value
        if not isinstance(node, ast.Name):
            return None
        parts.append(self.alias.get(node.id, node.id))
        return ".".join(reversed(parts))


def _under(name, target):
    return name == target or name.startswith(target + ".")


def _docstrings(tree):
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            body = getattr(node, "body", [])
            if body and isinstance(body[0], ast.Expr) and isinstance(body[0].value, ast.Constant) \
                    and isinstance(body[0].value.value, str):
                yield body[0].lineno, body[0].value.value


def _mode_of(call, index):
    for kw in call.keywords:
        if kw.arg == "mode":
            return kw.value
    return call.args[index] if len(call.args) > index else None


def _write_mode(node):
    """True when the mode node may write (non-literal modes count as writes)."""
    if node is None:
        return False
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return any(c in node.value for c in "wax+")
    return True


def ast_violations(rule, value, path, src):
    try:
        tree = ast.parse(src, filename=path)
    except SyntaxError as e:
        return [(e.lineno or 0, f"cannot parse: {e.msg}")]
    names = _Names(tree)
    out = []
    vals = [str(v) for v in _as_list(value)]
    if rule == "imports_within":
        for node in ast.walk(tree):
            mods = []
            if isinstance(node, ast.Import):
                mods = [a.name for a in node.names]
            elif isinstance(node, ast.ImportFrom):
                mods = [node.module] if node.module else [a.name for a in node.names]
            for m in mods:
                if not any(_under(m, v) for v in vals):
                    out.append((node.lineno, f"import {m} not in allowed list"))
    elif rule == "no_calls":
        for node in ast.walk(tree):
            if isinstance(node, ast.Call):
                d = names.dotted(node.func)
                if d and any(_under(d, v) for v in vals):
                    out.append((node.lineno, f"call {d}"))
    elif rule == "no_attrs":
        seen = set()
        for node in ast.walk(tree):
            d = None
            if isinstance(node, ast.Attribute):
                d = names.dotted(node)
            elif isinstance(node, ast.Name) and node.id in names.alias:
                d = names.alias[node.id]
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                for a in node.names:
                    full = f"{node.module}.{a.name}"
                    if any(full == v for v in vals):
                        out.append((node.lineno, f"import of {full}"))
                continue
            if d and any(d == v for v in vals) and (node.lineno, d) not in seen:
                seen.add((node.lineno, d))
                out.append((node.lineno, f"reference {d}"))
    elif rule == "no_string":
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, (str, bytes)):
                text = node.value if isinstance(node.value, str) else node.value.decode("utf-8", "replace")
                for v in vals:
                    if v in text:
                        out.append((node.lineno, f"string contains {v!r}"))
    elif rule == "no_hangul_comments":
        try:
            for tok in tokenize.generate_tokens(io.StringIO(src).readline):
                if tok.type == tokenize.COMMENT and HANGUL.search(tok.string):
                    out.append((tok.start[0], "Hangul in comment"))
        except (tokenize.TokenError, SyntaxError) as e:
            out.append((0, f"cannot tokenize: {e}"))
        for ln, doc in _docstrings(tree):
            if HANGUL.search(doc):
                out.append((ln, "Hangul in docstring"))
    elif rule == "no_write_ops":
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            d = names.dotted(node.func) or ""
            attr = node.func.attr if isinstance(node.func, ast.Attribute) else None
            if d in ("open", "io.open", "codecs.open", "builtins.open") or d == "os.fdopen":
                if _write_mode(_mode_of(node, 1)):
                    out.append((node.lineno, f"{d} in write mode"))
            elif d.startswith("os.") and d[3:] in OS_WRITE:
                out.append((node.lineno, f"call {d}"))
            elif d == "os.open":
                flags = node.args[1] if len(node.args) > 1 else None
                used = {n.attr for n in ast.walk(flags)
                        if isinstance(n, ast.Attribute)} if flags is not None else set()
                used |= {n.id for n in ast.walk(flags) if isinstance(n, ast.Name)} if flags is not None else set()
                if used & OS_WRITE_FLAGS or flags is None or not used:
                    out.append((node.lineno, "os.open with write flags"))
            elif _under(d, "shutil"):
                out.append((node.lineno, f"call {d}"))
            elif attr in ("write_text", "write_bytes"):
                out.append((node.lineno, f"call .{attr}"))
            elif attr == "open" and not d.startswith(("os.", "io.", "codecs.")) and _write_mode(_mode_of(node, 0)):
                out.append((node.lineno, f"{d or '.open'} in write mode"))
    else:
        raise CaseError(f"ast rule must be one of {', '.join(AST_RULES)}: {rule!r}")
    return sorted(out)


def kind_ast(case, ctx):
    expect = case.get("expect") or {}
    unknown = set(expect) - {"violations"}
    if unknown:
        return (False, f"unknown expect keys {sorted(unknown)}")
    allowed = int(expect.get("violations", 0))
    rule = case.get("rule")
    if rule not in AST_RULES:
        raise CaseError(f"ast rule must be one of {', '.join(AST_RULES)}: {rule!r}")
    if rule in ("imports_within", "no_calls", "no_string", "no_attrs") and not _as_list(case.get("value")):
        raise CaseError(f"ast {rule} needs 'value'")
    errs = []
    for f in resolve_files(case.get("files"), ctx):
        try:
            with open(f, encoding="utf-8") as fh:
                src = fh.read()
        except (OSError, UnicodeDecodeError) as e:
            raise CaseError(f"cannot read {Path(f).name}: {e}")
        for ln, msg in ast_violations(rule, case.get("value"), f, src):
            errs.append(f"{rel(f, ctx)}:{ln} {rule}: {msg}")
    return errs if len(errs) > allowed else []


# ---------------------------------------------------------------- dag

def find_cycle(nodes, edges):
    """A list of nodes forming a cycle, or None."""
    succ = {n: [] for n in nodes}
    for a, b in edges:
        succ.setdefault(a, []).append(b)
        succ.setdefault(b, [])
    color, stack = {}, []

    def visit(n):
        color[n] = 1
        stack.append(n)
        for m in succ[n]:
            if color.get(m) == 1:
                return stack[stack.index(m):] + [m]
            if not color.get(m):
                c = visit(m)
                if c:
                    return c
        stack.pop()
        color[n] = 2
        return None

    for n in sorted(succ):
        if not color.get(n):
            c = visit(n)
            if c:
                return c
    return None


def kind_dag(case, ctx):
    expect = case.get("expect") or {}
    unknown = set(expect) - DAG_EXPECT
    if unknown:
        return (False, f"unknown expect keys {sorted(unknown)}")
    if not expect:
        return (False, "dag needs an expect")
    errs = []
    path = None
    if case.get("file"):
        files = resolve_files(case["file"], ctx)
        if len(files) != 1:
            raise CaseError(f"dag 'file' must name one file, got {len(files)}")
        path = files[0]
    sc = scope(read_lines(path), case.get("section")) if path else None
    edges, row_nodes = [], []
    if case.get("edges") is not None:
        for e in case["edges"]:
            if not (isinstance(e, list) and len(e) == 2 and all(isinstance(x, str) for x in e)):
                raise CaseError(f"edge must be [from, to]: {e!r}")
            edges.append((e[0], e[1]))
        nodes = sorted({x for e in edges for x in e})
    else:
        if sc is None or not case.get("rowRegex") or not case.get("refRegex"):
            raise CaseError("dag needs 'edges' or file + rowRegex + refRegex")
        rrx = compile_re(case["rowRegex"], "rowRegex")
        frx = compile_re(case["refRegex"], "refRegex")
        preds = {}
        for n, t, fz in sc:
            m = rrx.search(t) if not fz else None
            if not m:
                continue
            node = m.group(1)
            if node in preds:
                errs.append(f"node {node} listed twice (L{n})")
            row_nodes.append(node)
            preds[node] = [r for r in frx.findall(m.group(2) if m.lastindex and m.lastindex >= 2 else "")
                           if isinstance(r, str)]
        for node, ps in preds.items():
            for p in ps:
                edges.append((p, node))
                if p not in preds:
                    errs.append(f"{node} depends on unknown node {p}")
        nodes = sorted(set(row_nodes) | {x for e in edges for x in e})
        if not row_nodes:
            errs.append(f"no row matches /{case['rowRegex']}/")
    if expect.get("acyclic") is True:
        cyc = find_cycle(nodes, edges)
        if cyc:
            errs.append("cycle: " + " -> ".join(cyc))
    if "nodesMin" in expect and len(nodes) < expect["nodesMin"]:
        errs.append(f"nodesMin: {len(nodes)} nodes < {expect['nodesMin']}")
    if "nodesEqualCount" in expect:
        spec = expect["nodesEqualCount"] or {}
        if path is None:
            raise CaseError("nodesEqualCount needs 'file'")
        prx = compile_re(spec.get("pattern"), "nodesEqualCount.pattern")
        sc2 = scope(read_lines(path), spec.get("section"))
        want = sum(1 for _, t, _ in sc2 if prx.search(t))
        have = len(row_nodes) if row_nodes else len(nodes)
        if have != want:
            errs.append(f"nodesEqualCount: {have} nodes != {want} lines of /{prx.pattern}/")
    if "nodesInFile" in expect:
        if sc is None:
            raise CaseError("nodesInFile needs 'file'")
        text = "\n".join(t for _, t, _ in sc)
        spec = expect["nodesInFile"]
        if spec is True:
            spec = {n: re.escape(n) for n in nodes}
        elif isinstance(spec, list):
            spec = {n: re.escape(n) for n in spec}
        elif not isinstance(spec, dict):
            raise CaseError("nodesInFile must be true, a list or a {node: regex} map")
        for n, rx in spec.items():
            if n not in nodes:
                errs.append(f"nodesInFile: {n} is not a node")
            elif not compile_re(rx, f"nodesInFile[{n}]").search(text):
                errs.append(f"nodesInFile: {n} (/{rx}/) not in {rel(path, ctx)}")
    return errs


# ---------------------------------------------------------------- registration

def _wrap(fn):
    def run(case, ctx):
        try:
            errs = fn(case, ctx)
        except CaseError as e:
            errs = [f"error: {e}"]
        if isinstance(errs, tuple):  # early (passed, message) return
            ok, msg = errs
            errs = [] if ok else [msg]
        shown = errs[:MAX_LISTED] + ([f"... {len(errs) - MAX_LISTED} more"] if len(errs) > MAX_LISTED else [])
        msg = "; ".join(shown)
        meta = case.get("failRegex")
        if meta is not None:
            if not errs:
                return (False, f"failRegex: comparison passed, expected a failure matching /{meta}/")
            if not re.search(meta, msg):
                return (False, f"failRegex: failure {msg[:300]!r} !~ /{meta}/")
            return (True, "")
        return (not errs, msg)
    run.__name__ = fn.__name__
    return run


KINDS = {"grep": _wrap(kind_grep), "ast": _wrap(kind_ast), "dag": _wrap(kind_dag)}

_DOC = ("# T\n## 1. Alpha\n| id | v |\n|---|---|\n| a | 1 |\n| b | 2 |\n"
        "- \uac00\ub098 [ok]\n## 2. Beta\n| c | 3 |\n")
_PY = "import os\n\ndef f(p):\n    with open(p) as h:\n        return h.read()\n"
_FX = {"files": {"doc.md": _DOC, "m.py": _PY}}

# selfExpect: PASS (must pass), FAIL (comparison must fail), FAIL:<text> (must fail with that text)
SELF_TEST = [
    {"id": "self.grep.ok", "kind": "grep", "setup": _FX, "files": "<ROOT>/doc.md", "section": r"^## 1\.",
     "pattern": r"^\| [ab] ", "expect": {"count": 2, "rowsExact": 2, "rowsAll": {"-1": r"^\d$"},
                                        "cells": [{"row": "^b$", "col": 1, "regex": "^2$"}], "distinctCol": 0}},
    {"id": "self.grep.mustfail", "kind": "grep", "setup": _FX, "files": "<ROOT>/doc.md", "section": r"^## 1\.",
     "pattern": r"^\| c ", "expect": {"min": 1}, "selfExpect": "FAIL"},
    {"id": "self.grep.nofile", "kind": "grep", "setup": _FX, "files": "<ROOT>/none.md", "pattern": "x",
     "expect": {"min": 0}, "selfExpect": "FAIL:no file matches"},
    {"id": "self.ast.ok", "kind": "ast", "setup": _FX, "files": "<ROOT>/m.py", "rule": "no_write_ops", "expect": {}},
    {"id": "self.ast.mustfail", "kind": "ast", "setup": _FX, "files": "<ROOT>/m.py", "rule": "imports_within",
     "value": ["sys"], "expect": {}, "selfExpect": "FAIL:import os"},
    {"id": "self.dag.ok", "kind": "dag", "edges": [["a", "b"], ["b", "c"]], "expect": {"acyclic": True, "nodesMin": 3}},
    {"id": "self.dag.mustfail", "kind": "dag", "edges": [["a", "b"], ["b", "a"]], "expect": {"acyclic": True},
     "selfExpect": "FAIL:cycle"},
    {"id": "self.text.failregex", "kind": "grep", "setup": _FX, "files": "<ROOT>/doc.md", "pattern": "zzz",
     "expect": {"min": 1}, "failRegex": r"min: /zzz/ 0 lines"},
]
