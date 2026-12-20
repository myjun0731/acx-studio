"""Read-only adapter for the SessionStart registry diff (act-prd-phase3 design 2.5, D-3-19): which plugins are enabled
and which plugin versions are installed. Does not enumerate skills, agents or workflows.

enabled_plugins(config_dir, root) -> {"name@marketplace": bool} or None
    enabledPlugins of <config_dir>/settings.json (user), <root>/.claude/settings.json (project) and
    <root>/.claude/settings.local.json (local), merged in that order (a later layer wins). A layer that cannot be read
    (missing, a link, not a regular file, larger than MAX_BYTES, not a UTF-8 JSON object) is skipped; a readable layer
    without an enabledPlugins object adds nothing. None when no layer could be read. Only string keys are kept; a
    value counts as enabled only when it is true.
installed_versions(config_dir) -> {"name@marketplace": sorted list of version strings} or None
    "plugins" of <config_dir>/plugins/installed_plugins.json (a list of install records with "version" each, or one
    such record). None when the file cannot be read or "plugins" is not an object.

config_dir and root are given by the caller (record.py); this module reads no environment. Return values never carry
a path. No function raises. Imports only the standard library (json, os, stat).
"""
import json
import os
import stat

MAX_BYTES = 262144
MAX_KEYS = 4096
SETTINGS = "settings.json"
LOCAL_SETTINGS = "settings.local.json"
INSTALLED = ("plugins", "installed_plugins.json")


def _is_link(st):
    """Symbolic link, or a Windows symlink/junction reparse point (same rule as rg_core)."""
    return stat.S_ISLNK(st.st_mode) or getattr(st, "st_reparse_tag", 0) in (0xA000000C, 0xA0000003)


def _read_json(path):
    """The JSON object in path, or None (missing, link, not regular, too large, unreadable, not an object)."""
    try:
        st = os.lstat(path)
        if _is_link(st) or not stat.S_ISREG(st.st_mode) or st.st_size > MAX_BYTES:
            return None
        with open(path, "rb") as f:
            data = f.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            return None
        doc = json.loads(data.decode("utf-8-sig"))
        return doc if isinstance(doc, dict) else None
    except Exception:
        return None


def _valid_dir(p):
    return isinstance(p, str) and bool(p) and "\x00" not in p


def enabled_plugins(config_dir, root):
    """Merged enabledPlugins (user, project, local), or None when no layer could be read. Never raises."""
    try:
        paths = []
        if _valid_dir(config_dir):
            paths.append(os.path.join(config_dir, SETTINGS))
        if _valid_dir(root):
            paths.append(os.path.join(root, ".claude", SETTINGS))
            paths.append(os.path.join(root, ".claude", LOCAL_SETTINGS))
        merged, read = {}, False
        for p in paths:
            doc = _read_json(p)
            if doc is None:
                continue
            read = True
            ep = doc.get("enabledPlugins")
            if not isinstance(ep, dict):
                continue
            for k, v in ep.items():
                if isinstance(k, str) and (k in merged or len(merged) < MAX_KEYS):
                    merged[k] = v is True
        return merged if read else None
    except Exception:
        return None


def installed_versions(config_dir):
    """{"name@marketplace": sorted versions} of installed_plugins.json, or None. Never raises."""
    try:
        if not _valid_dir(config_dir):
            return None
        doc = _read_json(os.path.join(config_dir, *INSTALLED))
        plugins = doc.get("plugins") if isinstance(doc, dict) else None
        if not isinstance(plugins, dict):
            return None
        out = {}
        for k, recs in plugins.items():
            if not isinstance(k, str) or len(out) >= MAX_KEYS:
                continue
            recs = [recs] if isinstance(recs, dict) else recs
            if not isinstance(recs, list):
                continue
            vs = {r.get("version") for r in recs if isinstance(r, dict) and isinstance(r.get("version"), str)}
            out[k] = sorted(vs)
        return out
    except Exception:
        return None
