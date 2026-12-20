"""freeze edit decision (act-prd-phase2c D-2c-12, design 2.3(h)). Pure module: no file, clock or environment access.

decide_edit(x) -> (decision | None, rule | None) for the edit hook point of rg_feat.decide. x carries the contract
keys of rg_feat.X_KEYS (freeze = rg_core.read_freeze(act) or None, root, act, nt, path, base, cfg).

Rules (in order)
  1. No freeze (x["freeze"] None), or freeze paths that fail the semantic check (rg_scope.freeze_paths None):
     no decision. A broken freeze turns the whole freeze off (fail-open, no error).
  2. The target is resolved against base (hook cwd under root, else root) and normalized (nt: case-folded, "\\" and
     "/" both separators, ".." folded lexically). The path flavour is the root's (x["nt"] or an nt root): a backslash
     in a POSIX file name does not switch the target to nt. On nt the Win32 device prefixes are removed first
     (\\\\?\\C:\\a and \\\\.\\C:\\a -> C:\\a, \\\\?\\UNC\\srv\\sh -> \\\\srv\\sh, also with "/"); any other device path
     (\\\\?\\GLOBALROOT, \\\\?\\Volume{..}, \\\\.\\pipe ...) cannot be placed and is ("deny", "G9") while the freeze
     is active, since it may name the act directory (fail-closed; finding review n1).
  3. Self protection: a target at or below the act directory (any letter case; NT trailing dots and spaces ignored)
     is ("deny", "G9") whatever freeze.action says, so the freeze cannot be rewritten or lifted by an edit while it
     is active.
  4. A target outside root is not freeze's business: no decision.
  5. A root-relative target inside one of the frozen paths (a .claude/worktrees/<name>/ prefix is stripped first) is
     allowed: no decision. Anything else is (freeze.action, "G9"), freeze.action being "deny" (default) or "ask".
  6. Windows 8.3 short names (act-prd-phase3 REQ-044, nt only): where rules 4 and 5 give no decision, a target with a
     short name component (rg_scope.has_short_name; below root its root-relative part, outside root the whole path)
     is ("ask", "G9"), since CLAUDE~1-style names may alias any long name. A decision of rules 2-5 is never weakened.
The reason text comes from rg_core.TEMPLATES["G9"] in edit.py; nothing here carries a path out.
Imports rg_scope only (stdlib otherwise). Inputs it cannot place give no decision; unexpected errors are left to the
feature isolation of rg_feat.decide (logged there, counted as no decision).
"""
import posixpath
import re

import rg_scope

RULE = "G9"

_DEVICE_RE = re.compile(r"^[\\/]{2}[?.][\\/]")          # \\?\  \\.\  (and the "/" spellings Win32 accepts)
_DEVICE_DRIVE_RE = re.compile(r"^[A-Za-z]:([\\/]|$)")
_DEVICE_UNC_RE = re.compile(r"^UNC(?:[\\/](.*))?$", re.IGNORECASE)
_POSIX_BS = "\uf000"        # stands in for a literal "\\" of a POSIX name so in_scope does not read it as a separator
ACTIONS = ("deny", "ask")
DEFAULT_ACTION = "deny"


def _text(v):
    return v if isinstance(v, str) and v and "\x00" not in v else None


def _action(cfg):
    """freeze.action from the (already validated) config; anything unexpected is the default deny."""
    freeze = cfg.get("freeze") if isinstance(cfg, dict) else None
    a = freeze.get("action") if isinstance(freeze, dict) else None
    return a if a in ACTIONS else DEFAULT_ACTION


def _in_act(n, a, nt):
    """n is the act directory a or below it, comparing components case-insensitively (case-insensitive volumes exist
    outside NT too) and, for NT, without the trailing dots and spaces Win32 drops (review-16 sec.19)."""
    sep = "\\" if nt else "/"

    def comps(p):
        out = []
        for c in p.split(sep):
            c = c.lower()
            if nt and c not in (".", ".."):
                c = c.rstrip(". ") or c
            out.append(c)
        return out

    nc, ac = comps(n), comps(a)
    if ac and ac[-1] == "":
        ac = ac[:-1]
    return len(nc) >= len(ac) and nc[:len(ac)] == ac


def _undevice(p):
    """Win32 device prefix removed: (path, True); (p, False) for a device path that names no drive or UNC share.

    \\\\?\\C:\\a, \\\\.\\C:\\a -> C:\\a; \\\\?\\UNC\\srv\\sh\\a -> \\\\srv\\sh\\a; anything without the prefix is unchanged."""
    if p is None or not _DEVICE_RE.match(p):
        return p, True
    rest = p[4:]
    if _DEVICE_DRIVE_RE.match(rest):
        return rest, True
    m = _DEVICE_UNC_RE.match(rest)
    if m and m.group(1):
        return "\\\\" + m.group(1), True
    return p, False


def _posix_abs(path, base):
    """POSIX resolution of path against base, keeping "\\" as an ordinary file name character."""
    p = path if path.startswith("/") else posixpath.join(base, path)
    return rg_scope.norm(p, False)


def _posix_rel(n, r):
    """"/" rel of the normalized n below the normalized root r, or None outside it ("\\" kept as a name character)."""
    if not rg_scope.under(n, r, False):
        return None
    if n == r:
        return ""
    cut = len(r) if r.endswith("/") else len(r) + 1
    return n[cut:].replace("\\", _POSIX_BS)


def _short(p):
    """p (normalized nt path, or its root-relative part) holds a Windows 8.3 short name component. An error in the
    predicate counts as a short name, so the edit is asked about instead of failing (AC-054-2)."""
    try:
        return rg_scope.has_short_name(p)
    except Exception:
        return True


def decide_edit(x):
    """(decision | None, "G9" | None) for one edit (see the module docstring)."""
    if not isinstance(x, dict):
        return (None, None)
    spec = x.get("freeze")
    if not isinstance(spec, dict):
        return (None, None)
    root, path = _text(x.get("root")), _text(x.get("path"))
    if root is None or path is None:
        return (None, None)
    nt = bool(x.get("nt")) or rg_scope.is_nt(root)
    paths = rg_scope.freeze_paths(spec.get("raw"), nt)
    if paths is None:
        return (None, None)
    act = _text(x.get("act")) or _text(spec.get("act"))
    base = _text(x.get("base")) or root

    if nt:
        root, ok = _undevice(root)
        if not ok:
            return (None, None)                 # a root we cannot place: nothing to compare against
        path, ok = _undevice(path)
        if not ok:
            return ("deny", RULE)               # unplaceable device path: may be the act dir (fail-closed)
        base, ok = _undevice(base)
        if not ok:
            base = root
        act, _ = _undevice(act)
        n, n_nt = rg_scope.resolve(path, base)
        if act is not None:
            a, a_nt = rg_scope.resolve(act, root)
            if a_nt == n_nt and (rg_scope.under(n, a, n_nt) or _in_act(n, a, n_nt)):
                return ("deny", RULE)
        rel = rg_scope.rel_of(n, root)
        if rel is None:
            return ("ask", RULE) if _short(n) else (None, None)
        if rg_scope.in_scope(rel, paths, True):
            return ("ask", RULE) if _short(rel) else (None, None)
        return (_action(x.get("cfg")), RULE)

    # POSIX root: the target keeps the POSIX flavour even when its name contains "\\" (finding review n1)
    if not root.startswith("/"):
        return (None, None)
    if not base.startswith("/") or rg_scope.is_nt(base):
        base = root
    n = _posix_abs(path, base)
    if act is not None:
        a = _posix_abs(act, root)
        if rg_scope.under(n, a, False) or _in_act(n, a, False):
            return ("deny", RULE)
    rel = _posix_rel(n, rg_scope.norm(root, False))
    if rel is None:
        return (None, None)
    if rg_scope.in_scope(rel, paths, False):
        return (None, None)
    return (_action(x.get("cfg")), RULE)
