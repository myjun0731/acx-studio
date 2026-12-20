"""Path scope semantics: normalization, root-relative paths, worktree detection, freeze paths.

Pure module: no file, clock, environment or stdin access, stdlib only, imports no other rg_* module.
This is the canonical copy of the path logic (act-prd-phase2c D-2c-18, design 2.3(a)). rg_gate keeps its own
copies (`_is_nt`, `_norm`, `_under`, `_resolve`, `_cwd_base`, `_worktree_of`, `_freeze_paths`, `_SHORT_NAME_RE`,
`_has_short_name`) so the gate
imports stay isolated; scripts/hooktest_scope.py holds the equivalence tests (2.3(o)).

Conventions
  - A root-relative path ("rel") uses "/" separators; "" is the root itself.
  - nt paths compare case-insensitively. rel_of keeps the case of the input when it can (so a worktree name can
    be used in a command again); path_key and in_scope fold the case themselves when nt is true.
  - Functions that read untrusted input never raise: a value they cannot place is None (or False).
"""

import hashlib
import ntpath
import posixpath
import re

WT_PREFIX = ".claude/worktrees"
WT_NAME_RE = r"^[A-Za-z0-9._-]{1,64}$"            # "." and ".." alone are excluded separately
FREEZE_MAX_PATHS = 8
FREEZE_MAX_LEN = 256

_WT_PARTS = tuple(WT_PREFIX.split("/"))
_WT_NAME = re.compile(WT_NAME_RE)
_DRIVE_ONLY_RE = re.compile(r"^[A-Za-z]:$")
_GITBASH_DRIVE_RE = re.compile(r"^/([A-Za-z])(/.*)?$")
_DRIVE_ANY_RE = re.compile(r"^[A-Za-z]:")
# Windows 8.3 short name component (act-prd-phase3 REQ-044, D-3-04): 1-6 name characters, "~", 1-6 digits and an
# optional extension of up to 3 characters. Lexical only: the file system is never asked which long name it aliases.
SHORT_NAME_RE = re.compile(r"^[^~\\/.]{1,6}~[0-9]{1,6}(\.[^\\/.]{0,3})?$", re.IGNORECASE)
_SEP_RE = re.compile(r"[\\/]")


# ---------------------------------------------------------------- copies of the gate path functions (0.1.x)

def is_nt(p):
    """Same as rg_gate._is_nt: a backslash anywhere or a leading drive letter."""
    return "\\" in p or re.match(r"^[A-Za-z]:", p) is not None


def norm(p, nt):
    """Same as rg_gate._norm. Lexical normalization; nt paths are case-folded; a bare drive "C:" is its root."""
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


def under(child, parent, nt):
    """Same as rg_gate._under: child is parent or below it (both normalized, same flavour)."""
    if child == parent:
        return True
    sep = "\\" if nt else "/"
    base = parent if parent.endswith(sep) else parent + sep
    return child.startswith(base)


def resolve(path, base):
    """Same as rg_gate._resolve: (normalized absolute path, is_nt); a relative path is joined to base first."""
    rnt = is_nt(base) if base else False
    p = path
    if rnt:
        m = _GITBASH_DRIVE_RE.match(p)
        if m:
            p = m.group(1) + ":\\" + (m.group(2) or "").lstrip("/")
    nt = is_nt(p)
    if not _is_abs(p, nt) and base:
        if rnt and p.startswith(("\\", "/")) and not p.startswith("\\\\"):
            p = ntpath.splitdrive(base)[0] + p
        else:
            p = (ntpath if rnt else posixpath).join(base, p)
        nt = rnt or is_nt(p)
    return norm(p, nt), nt


# ---------------------------------------------------------------- root-relative paths (2c)

def _ok_str(s):
    return isinstance(s, str) and s != "" and "\0" not in s


def _rel(path, root):
    """(rel, nt) or None. nt is true when either side is an nt path; both are then normalized as nt."""
    if not _ok_str(path) or not _ok_str(root):
        return None
    try:
        nt = is_nt(root) or is_nt(path)
        if not _is_abs(root, nt):
            return None
        n, _ = resolve(path, root)          # nt root or nt path -> resolve already returns the nt flavour
        r = norm(root, nt)
        if not under(n, r, nt):
            return None
        if n == r:
            return "", nt
        sep = "\\" if nt else "/"
        cut = len(r) if r.endswith(sep) else len(r) + 1
        rest = n[cut:]
        if nt:
            # keep the input's case: normpath without normcase has the same length for the names we compare
            cased, _ = _resolve_cased(path, root)
            if cased is not None and len(cased) == len(n) and cased.lower() == n.lower():
                rest = cased[cut:]
            rest = rest.replace("\\", "/")
        return rest, nt
    except Exception:
        return None


def _resolve_cased(path, root):
    """The nt resolution of path against root without case folding (None when it does not apply)."""
    p = path
    m = _GITBASH_DRIVE_RE.match(p)
    if m and is_nt(root):
        p = m.group(1) + ":\\" + (m.group(2) or "").lstrip("/")
    if not _is_abs(p, True):
        if p.startswith(("\\", "/")) and not p.startswith("\\\\"):
            p = ntpath.splitdrive(root)[0] + p
        else:
            p = ntpath.join(root, p)
    if _DRIVE_ONLY_RE.match(p):
        p += "\\"
    n = ntpath.normpath(p)
    if re.match(r"^[A-Za-z]:$", n):
        n += "\\"
    return n, True


def rel_of(path, root):
    """"/"-separated path of path relative to root ("" = root itself), or None when it is outside root."""
    r = _rel(path, root)
    return None if r is None else r[0]


def _wt_name(parts, nt):
    """The worktree name when parts start with .claude/worktrees/<name>, else None."""
    if len(parts) < 3:
        return None
    head = tuple(x.lower() for x in parts[:2]) if nt else tuple(parts[:2])
    name = parts[2]
    if head != _WT_PARTS or name in (".", "..") or not _WT_NAME.match(name):
        return None
    return name


def worktree_rel(path, root):
    """<root>/.claude/worktrees/<name> (or below it) -> ".claude/worktrees/<name>", else None."""
    r = _rel(path, root)
    if r is None or r[0] == "":
        return None
    name = _wt_name(r[0].split("/"), r[1])
    return None if name is None else WT_PREFIX + "/" + name


def strip_worktree(rel, nt=False):
    """".claude/worktrees/<name>/x/y" -> "x/y" (the worktree directory itself -> ""), anything else unchanged.

    The prefix is matched case-sensitively unless nt is true; "\\" counts as a separator."""
    if not isinstance(rel, str):
        return rel
    parts = rel.replace("\\", "/").split("/")
    if _wt_name(parts, nt) is None:
        return rel
    return "/".join(parts[3:])


def _clean_rel(rel):
    """Lexically normalized "/" rel, or None when it is absolute, has a drive, or climbs out of the root."""
    if not _ok_str(rel):
        return None
    s = rel.replace("\\", "/")
    if s.startswith("/") or _DRIVE_ANY_RE.match(s):
        return None
    s = posixpath.normpath(s)
    if s == ".." or s.startswith("../"):
        return None
    return "" if s == "." else s


def in_scope(rel, paths, nt):
    """rel (root-relative) is one of paths or below one; a worktree prefix is stripped first ({root/p} U {wt/p})."""
    try:
        r = _clean_rel(rel)
        if r is None or not isinstance(paths, (list, tuple)):
            return False
        cands = {r}
        s = strip_worktree(r, nt)
        if s != r:
            c = _clean_rel(s) if s else ""
            if c is not None:
                cands.add(c)
        if nt:
            cands = {c.lower() for c in cands}
        for p in paths:
            q = _clean_rel(p) if isinstance(p, str) else None
            if not q:
                continue
            if nt:
                q = q.lower()
            for c in cands:
                if c == q or c.startswith(q + "/"):
                    return True
        return False
    except Exception:
        return False


def path_key(rel, nt):
    """sha256 of rel as 16 hex characters; claims.json stores this instead of the path. When nt, rel is case-folded and
    every component loses the trailing dots and spaces Win32 drops ("a.py." and "a.py " open a.py), so the aliases of
    one file share a key."""
    if nt:
        s = "/".join((c.rstrip(". ") or c) if c not in (".", "..") else c for c in rel.lower().split("/"))
    else:
        s = rel
    return hashlib.sha256(s.encode("utf-8", "surrogatepass")).hexdigest()[:16]


def has_short_name(path):
    """True when one component of path ("/" and "\\" both separate) is a Windows 8.3 short name (SHORT_NAME_RE).

    A short name may alias any long name (for example CLAUDE~1 -> .claude), so callers treat such a path as one they
    cannot place (nt paths only, act-prd-phase3 REQ-044). A component is matched without the trailing dots and spaces
    Win32 drops ("CLAUDE~1 " and "CLAUDE~1.." name CLAUDE~1; 3C-04 sec.3c.03). Not a string: False. rg_gate keeps the
    copy _has_short_name; scripts/hooktest_scope.shortname holds the equivalence test (D-3-04)."""
    if not isinstance(path, str):
        return False
    return any(SHORT_NAME_RE.fullmatch(c.rstrip(". ") or c) is not None for c in _SEP_RE.split(path))


def freeze_paths(raw, nt):
    """Semantic check of freeze.json paths (D-2c-12/18): normalized "/" rels, or None if any entry is invalid.

    Rejected: not a list of 1..8 strings of 1..256 characters, NUL, absolute paths (incl. UNC), drive letters,
    ".." escapes, empty values and "." alone. "\\" is a separator; nt results are case-folded."""
    try:
        if not isinstance(raw, list) or not 1 <= len(raw) <= FREEZE_MAX_PATHS:
            return None
        out = []
        for p in raw:
            if not isinstance(p, str) or not 1 <= len(p) <= FREEZE_MAX_LEN or "\0" in p:
                return None
            s = p.replace("\\", "/")
            if s.startswith("/") or _DRIVE_ANY_RE.match(s):
                return None
            s = posixpath.normpath(s)
            if s in (".", "..") or s.startswith("../") or s.startswith("/"):
                return None
            out.append(s.lower() if nt else s)
        return out
    except Exception:
        return None
