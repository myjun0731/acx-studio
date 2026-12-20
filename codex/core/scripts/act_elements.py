#!/usr/bin/env python
"""act element scanner: the one place that enumerates what a plugin directory holds.

Repository tools (scripts/act_inventory.py, check_taxonomy) and the runtime router (core skills/route/route.py)
import this module. No other file may define its own element enumeration (AC-028-2).

Kinds
  skill             skills/<name>/ with a SKILL.md                       name = directory name, path = skills/<name>
  agent             agents/<name>.md                                     name = file stem
  workflow          workflows/<name>.js                                  name = file stem
  command           commands/<name>.md                                   name = file stem
  docs              README.md / CHANGELOG.md (any *.md at the plugin root that is not a notice),
                    workflows/*.md, docs/**/*.md, skills/<s>/*.md other than SKILL.md
  hooks             every file under hooks/
  notice            ATTRIBUTION.md, THIRD_PARTY_NOTICES.md, NOTICE*, LICENSE* at the plugin root
  rules-payload     every file under rules-payload/
  settings-payload  every file under settings/
For the non-element kinds (docs, hooks, notice, rules-payload, settings-payload) name = path, so (plugin, kind, name)
stays unique inside one plugin. Paths are POSIX and relative to the plugin directory.

Output order follows design 2.4: (plugin, kind order S<A<W<C<docs<hooks<notice<rules-payload<settings-payload, name),
compared by code point. Nothing here reads the clock, the user name or absolute paths into its results.
Standard library only.
"""
import os
import re

KINDS = ("skill", "agent", "workflow", "command", "hooks", "rules-payload", "settings-payload", "docs", "notice")
ELEMENT_KINDS = ("skill", "agent", "workflow", "command")
KIND_ORDER = ("skill", "agent", "workflow", "command", "docs", "hooks", "notice", "rules-payload", "settings-payload")
_KIND_RANK = {k: i for i, k in enumerate(KIND_ORDER)}

NOTICE_FILES = ("ATTRIBUTION.md", "THIRD_PARTY_NOTICES.md")
NOTICE_PREFIXES = ("NOTICE", "LICENSE")
SKIP_DIRS = ("__pycache__", ".git", "node_modules")
SKIP_SUFFIXES = (".pyc", ".pyo")


def _listdir(path):
    try:
        return sorted(os.listdir(path))
    except OSError:
        return []


def _isfile(path):
    return os.path.isfile(path) and not os.path.islink(path)


def _isdir(path):
    return os.path.isdir(path) and not os.path.islink(path)


def _walk_files(base, rel_prefix):
    """Every regular file under base (recursively, sorted), as POSIX paths prefixed with rel_prefix."""
    out = []
    for name in _listdir(base):
        full = os.path.join(base, name)
        rel = f"{rel_prefix}/{name}"
        if _isdir(full):
            if name not in SKIP_DIRS:
                out.extend(_walk_files(full, rel))
        elif _isfile(full) and not name.endswith(SKIP_SUFFIXES):
            out.append(rel)
    return out


def _is_notice(name):
    return name in NOTICE_FILES or name.upper().startswith(NOTICE_PREFIXES)


def sort_key(e):
    """Design 2.4 row order. Unknown kinds sort after the known ones; path breaks any remaining tie."""
    return (e.get("plugin", ""), _KIND_RANK.get(e.get("kind"), len(KIND_ORDER)), e.get("name", ""), e.get("path", ""))


def scan_plugin_dir(plugin_dir, plugin):
    """Enumerate the elements and non-element assets of one plugin directory.

    Returns a list of {kind, plugin, name, path} sorted by sort_key. A missing directory yields an empty list.
    """
    out = []

    def add(kind, name, path):
        out.append({"kind": kind, "plugin": plugin, "name": name, "path": path})

    if not _isdir(plugin_dir):
        return out

    # plugin root: notices and loose markdown
    for name in _listdir(plugin_dir):
        if not _isfile(os.path.join(plugin_dir, name)):
            continue
        if _is_notice(name):
            add("notice", name, name)
        elif name.lower().endswith(".md"):
            add("docs", name, name)

    # skills/<name>/SKILL.md (+ sibling *.md documents at the skill top level)
    sroot = os.path.join(plugin_dir, "skills")
    for sname in _listdir(sroot):
        sdir = os.path.join(sroot, sname)
        if not (_isdir(sdir) and _isfile(os.path.join(sdir, "SKILL.md"))):
            continue
        add("skill", sname, f"skills/{sname}")
        for fname in _listdir(sdir):
            if fname != "SKILL.md" and fname.lower().endswith(".md") and _isfile(os.path.join(sdir, fname)):
                rel = f"skills/{sname}/{fname}"
                add("docs", rel, rel)

    for sub, kind, ext in (("agents", "agent", ".md"), ("workflows", "workflow", ".js"), ("commands", "command", ".md")):
        base = os.path.join(plugin_dir, sub)
        for fname in _listdir(base):
            if fname.endswith(ext) and _isfile(os.path.join(base, fname)):
                add(kind, fname[: -len(ext)], f"{sub}/{fname}")

    # workflows/*.md (README etc.) are documents, never workflows
    wroot = os.path.join(plugin_dir, "workflows")
    for fname in _listdir(wroot):
        if fname.lower().endswith(".md") and _isfile(os.path.join(wroot, fname)):
            rel = f"workflows/{fname}"
            add("docs", rel, rel)

    for rel in _walk_files(os.path.join(plugin_dir, "docs"), "docs"):
        if rel.lower().endswith(".md"):
            add("docs", rel, rel)

    for sub, kind in (("hooks", "hooks"), ("rules-payload", "rules-payload"), ("settings", "settings-payload")):
        for rel in _walk_files(os.path.join(plugin_dir, sub), sub):
            add(kind, rel, rel)

    out.sort(key=sort_key)
    return out


# ---- metadata readers ----------------------------------------------------------------------------------------------

def _read_text(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return ""


def _unquote(s):
    s = s.strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in "\"'":
        return s[1:-1]
    return s


def _split_list(s):
    """'[a, b]' or 'a, b' -> ['a', 'b']."""
    s = s.strip()
    if s.startswith("[") and s.endswith("]"):
        s = s[1:-1]
    return [_unquote(x) for x in s.split(",") if _unquote(x)]


def read_frontmatter(path):
    """Read name, description, tags, tools from a SKILL.md / agent / command frontmatter.

    Minimal YAML: top-level scalars, folded/literal blocks, inline or block lists, and metadata.tags.
    tags falls back to metadata.tags. tools is None when the key is absent (an agent that omits tools inherits all).
    Returns {} when the file has no frontmatter.
    """
    m = re.match(r"^﻿?---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|$)", _read_text(path), re.S)
    if not m:
        return {}
    top, meta, cur, buf, items = {}, {}, None, [], None

    def flush():
        if cur is None:
            return
        if items is not None and items:
            top[cur] = items
        else:
            top[cur] = " ".join(buf).strip()

    for line in m.group(1).splitlines():
        km = re.match(r"^([A-Za-z_][\w-]*):\s*(.*)$", line)
        if km:
            flush()
            cur, rest = km.group(1), km.group(2).strip()
            items = None
            if rest in (">", ">-", "|", "|-", ""):
                buf = []
                if rest == "":
                    items = []
            else:
                buf = [_unquote(rest)]
            continue
        if cur is None:
            continue
        if cur == "metadata":
            mm = re.match(r"^\s+([A-Za-z_][\w-]*):\s*(.*)$", line)
            if mm:
                meta[mm.group(1)] = mm.group(2).strip()
            continue
        lm = re.match(r"^\s*-\s+(.*)$", line)
        if items is not None and lm:
            items.append(_unquote(lm.group(1)))
        elif line.strip():
            items = None if not items else items
            buf.append(line.strip())
    flush()

    def as_list(v):
        if v is None:
            return None
        if isinstance(v, list):
            return v
        return _split_list(v) if v else []

    tags = as_list(top.get("tags"))
    if tags is None:
        tags = as_list(meta.get("tags"))
    tools = top.get("tools")
    desc = top.get("description")
    return {
        "name": top.get("name") if isinstance(top.get("name"), str) else None,
        "description": desc if isinstance(desc, str) else (" ".join(desc) if isinstance(desc, list) else None),
        "tags": tags or [],
        "tools": as_list(tools),
    }


_META_START = re.compile(r"export\s+const\s+meta\s*=\s*\{")


def _object_span(text, start):
    """Index just past the '}' closing the '{' at text[start], skipping strings and comments. None if unbalanced."""
    depth, i, n = 0, start, len(text)
    while i < n:
        c = text[i]
        if c in "'\"`":
            q, i = c, i + 1
            while i < n and text[i] != q:
                i += 2 if text[i] == "\\" else 1
        elif text.startswith("//", i):
            j = text.find("\n", i)
            i = n if j < 0 else j
        elif text.startswith("/*", i):
            j = text.find("*/", i + 2)
            i = n if j < 0 else j + 1
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return None


_STR = r"""'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`"""


def _js_unescape(s):
    return re.sub(r"\\(.)", lambda m: {"n": "\n", "t": "\t"}.get(m.group(1), m.group(1)), s)


def workflow_meta(path):
    """Statically parse `export const meta = {...}` in a workflow .js file.

    Returns the top-level string properties (name, description, whenToUse, ...) and string-array properties
    (tags, ...) of the meta object, or None when the file has no parsable meta. The file is never executed.
    """
    text = _read_text(path)
    m = _META_START.search(text)
    if not m:
        return None
    end = _object_span(text, m.end() - 1)
    if end is None:
        return None
    body = text[m.end():end - 1]
    out, depth, i, n = {}, 0, 0, len(body)
    key_re = re.compile(r"([A-Za-z_$][\w$]*)\s*:\s*")
    while i < n:
        c = body[i]
        if c in "'\"`":
            q, i = c, i + 1
            while i < n and body[i] != q:
                i += 2 if body[i] == "\\" else 1
            i += 1
            continue
        if body.startswith("//", i):             # comments: a quote inside one is not a string (V199)
            j = body.find("\n", i)
            i = n if j < 0 else j
            continue
        if body.startswith("/*", i):
            j = body.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        if c in "{[(":
            depth += 1
        elif c in "}])":
            depth -= 1
        elif depth == 0:
            km = key_re.match(body, i)
            if km and (i == 0 or not (body[i - 1].isalnum() or body[i - 1] in "_$")):
                key, j = km.group(1), km.end()
                sm = re.match(_STR, body[j:])
                if sm:
                    out[key] = _js_unescape(next(g for g in sm.groups() if g is not None))
                    i = j + sm.end()
                    continue
                if body.startswith("[", j):
                    close = body.find("]", j)
                    inner = body[j + 1:close] if close > 0 else ""
                    vals = [next(g for g in s.groups() if g is not None) for s in re.finditer(_STR, inner)]
                    if vals and not re.sub(_STR, "", inner).replace(",", "").strip():
                        out[key] = [_js_unescape(v) for v in vals]
                i = j
                continue
        i += 1
    return out
