"""Expected plugin registry diff at session start (act-prd-phase3 design 2.5, D-3-02, D-3-03; ADR-033).

parse(doc)                                   -> list of entry dicts, or None when doc breaks registry.v1
diff(entries, exhaustive, enabled, installed) -> sorted list of (verdict, name, marketplace, expected, installed)
on_session(state, x)                          -> None; appends at most MAX_LINES result tuples to x["out"]

parse checks registry.v1.schema.json by hand (no schema validator at run time): a JSON object with only the keys
version (1), exhaustive (bool, optional) and entries (a list of at most MAX_ENTRIES objects). Every entry has only the
keys kind (plugin | skill | mcp), name, marketplace (optional, same pattern as name) and version (optional). One bad
entry makes the whole file invalid (no output at all, AC-038-5).

diff compares kind "plugin" entries only; skill and mcp entries are accepted but not compared yet (D-3-03). The key
of an enabled plugin is "name@marketplace"; an entry without marketplace matches every enabled plugin of that name.
  missing  the entry matches no enabled plugin (enabledPlugins value true).
  version  the entry has a version, the installed list could be read (installed is not None) and no installed version
           of a matching plugin equals it. installed is the newest of the installed versions (sorted), or None.
  extra    only with exhaustive true: an enabled plugin that no plugin entry matches.
Order: missing, version, extra; inside a verdict (name.casefold(), marketplace or "") ascending. Duplicate entries
(same name and marketplace) count once.

on_session: x["registry"] is the decoded registry.json (before parse) or None, x["inventory"] is
{"enabled": dict | None, "installed": dict | None} from rg_inventory. Nothing happens when parse fails or enabled is
None. The first MAX_LINES tuples go to x["out"], followed by ("more", d - MAX_LINES) when d > MAX_LINES. The module
builds no text: record.py renders the tuples with the fixed rg_core T_SESSION_REGISTRY_* templates.

Pure module: no files, time, environment; state is not touched. Imports only the standard library.
"""
import re

VERSION = 1
MAX_ENTRIES = 256
MAX_LINES = 5
KINDS = ("plugin", "skill", "mcp")
COMPARED_KINDS = ("plugin",)
VERDICTS = ("missing", "version", "extra")
TOP_KEYS = ("version", "exhaustive", "entries")
ENTRY_KEYS = ("kind", "name", "marketplace", "version")
NAME_RE = re.compile(r"[A-Za-z0-9_.-]{1,64}")
VER_RE = re.compile(r"[0-9A-Za-z.+-]{1,32}")


def _is_str_match(v, rx):
    return isinstance(v, str) and rx.fullmatch(v) is not None


def _entry(e):
    """One validated entry dict (only the keys present), or None."""
    if not isinstance(e, dict) or any(k not in ENTRY_KEYS for k in e):
        return None
    if e.get("kind") not in KINDS or not isinstance(e.get("kind"), str):
        return None
    if not _is_str_match(e.get("name"), NAME_RE):
        return None
    if "marketplace" in e and not _is_str_match(e["marketplace"], NAME_RE):
        return None
    if "version" in e and not _is_str_match(e["version"], VER_RE):
        return None
    return {k: e[k] for k in ENTRY_KEYS if k in e}


def parse(doc):
    """List of entry dicts of a registry.v1 document, or None when doc breaks the schema. Never raises."""
    try:
        if not isinstance(doc, dict) or any(k not in TOP_KEYS for k in doc):
            return None
        v = doc.get("version")
        if isinstance(v, bool) or not isinstance(v, (int, float)) or v != VERSION:
            return None
        if "exhaustive" in doc and not isinstance(doc["exhaustive"], bool):
            return None
        entries = doc.get("entries")
        if not isinstance(entries, list) or len(entries) > MAX_ENTRIES:
            return None
        out = []
        for e in entries:
            ent = _entry(e)
            if ent is None:
                return None
            out.append(ent)
        return out
    except Exception:
        return None


def _split(key):
    name, sep, mkt = key.partition("@")
    return name, (mkt if sep else None)


def _matches(entry, key):
    name, mkt = _split(key)
    if entry.get("marketplace") is not None:
        return name == entry["name"] and mkt == entry["marketplace"]
    return name == entry["name"]


def _sort_key(t):
    return (VERDICTS.index(t[0]), t[1].casefold(), t[2] or "")


def _ver_key(v):
    """Sort key for an installed version string: numeric dot parts compare as numbers ("0.10.0" > "0.9.5"), a
    release sorts after its prerelease ("1.0.0" > "1.0.0-beta"), build metadata ("+...") is ignored. Non-numeric
    parts compare as text after numbers, so any string gets a total order."""
    core, _, pre = v.split("+", 1)[0].partition("-")

    def parts(s):
        return tuple((0, int(p), "") if p.isdigit() else (1, 0, p) for p in s.split("."))

    return parts(core), 0 if pre else 1, parts(pre) if pre else ()


def diff(entries, exhaustive, enabled, installed):
    """Sorted (verdict, name, marketplace | None, expected | None, installed | None) tuples (see the docstring)."""
    on = sorted(k for k, v in enabled.items() if isinstance(k, str) and v is True) if isinstance(enabled, dict) else []
    inst = installed if isinstance(installed, dict) else None
    seen, plugins, res = set(), [], []
    for e in entries or ():
        if not isinstance(e, dict) or e.get("kind") not in COMPARED_KINDS:
            continue
        ident = (e.get("name"), e.get("marketplace"))
        if ident in seen:
            continue
        seen.add(ident)
        plugins.append(e)
    for e in plugins:
        hits = [k for k in on if _matches(e, k)]
        if not hits:
            res.append(("missing", e["name"], e.get("marketplace"), None, None))
            continue
        want = e.get("version")
        if want is None or inst is None:
            continue
        have = []
        for k in hits:
            vs = inst.get(k)
            if isinstance(vs, list):
                have.extend(v for v in vs if isinstance(v, str))
        if want not in have:
            res.append(("version", e["name"], e.get("marketplace"), want, max(have, key=_ver_key) if have else None))
    if exhaustive is True:
        for k in on:
            if not any(_matches(e, k) for e in plugins):
                name, mkt = _split(k)
                res.append(("extra", name, mkt, None, None))
    res.sort(key=_sort_key)
    return res


def on_session(state, x):
    """Append the first MAX_LINES diff tuples (and ("more", n) beyond them) to x["out"]."""
    entries = parse(x.get("registry"))
    inv = x.get("inventory") if isinstance(x.get("inventory"), dict) else {}
    enabled = inv.get("enabled")
    out = x.get("out")
    if entries is None or not isinstance(enabled, dict) or not isinstance(out, list):
        return None
    res = diff(entries, x["registry"].get("exhaustive") is True, enabled, inv.get("installed"))
    out.extend(res[:MAX_LINES])
    if len(res) > MAX_LINES:
        out.append(("more", len(res) - MAX_LINES))
    return None
