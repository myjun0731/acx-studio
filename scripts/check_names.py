#!/usr/bin/env python
"""Name collision check (names): new act plugin and skill names must not clash with names outside act.

Rules (fixed)
  other-market  the name is a plugin name of a marketplace other than act in `claude plugin list --json --available`
                (`available[].marketplaceName != "act"`). Official marketplaces count too: `data` is rejected.
  synced        the name is an installed plugin id `<name>@synced` (host-synced plugins are not in `available`).
  installed     the name is an installed plugin id `<name>@<market>` whose market is neither act nor synced.
  skill-dup     the name is the leaf name of a skill in more than one local plugin (plugins/*/skills/<name>/SKILL.md),
                so `<plugin>:<name>` would be ambiguous. One existing skill of that name is fine (it is the skill
                itself, e.g. sdlc:retro). Skills are enumerated by plugins/core/scripts/act_elements.scan_plugin_dir,
                the single element scanner (AC-028-2).

Names checked
  --names a,b,...  else the role plugin names of the taxonomy: research, arch, build, qa, review, docs.
  A name is lowercased and must match [a-z0-9][a-z0-9-]* (else exit 2).

Source of the plugin list
  --available-json FILE  a saved `claude plugin list --json --available` output ({"installed": [...], "available":
                         [...]}; a bare list is read as `available`). Else the command is run (timeout 120 s).
  --plugins-dir DIR      the local plugins folder for skill-dup (default: plugins/ of this repository).

Output: `ERROR <name> <rule> count=<n>` per finding (market names are not printed: a local or private marketplace name
must not end up in evidence files); last line always `[names] names=<n> available=<m> installed=<k> conflicts=<c>`.
Exit: 0 no conflicts, 1 conflicts, 2 configuration error (unreadable JSON, CLI failure, bad name, scanner missing).
"""
import argparse, json, re, subprocess, sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

ROOT = Path(__file__).resolve().parents[1]
ACT = "acx-studio"  # this marketplace (act upstream used "act")
SYNCED = "synced"
DEFAULT_NAMES = ("research", "arch", "build", "qa", "review", "docs")
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
CLI = ["claude", "plugin", "list", "--json", "--available"]
CLI_TIMEOUT = 120


class ConfigError(Exception):
    """Configuration error: exit 2."""


def load_listing(path):
    """(available, installed) lists from a saved file or the live CLI."""
    if path:
        try:
            text = Path(path).read_text(encoding="utf-8")
        except OSError as e:
            raise ConfigError("cannot read %s: %s" % (path, e.strerror or e))
    else:
        try:
            p = subprocess.run(CLI, capture_output=True, timeout=CLI_TIMEOUT)
        except (OSError, subprocess.TimeoutExpired) as e:
            raise ConfigError("claude plugin list failed: %s" % type(e).__name__)
        if p.returncode != 0:
            raise ConfigError("claude plugin list exited %d" % p.returncode)
        text = p.stdout.decode("utf-8", "replace")
    try:
        data = json.loads(text)
    except ValueError:
        raise ConfigError("plugin list is not JSON")
    if isinstance(data, list):
        data = {"available": data}
    if not isinstance(data, dict):
        raise ConfigError("plugin list must be an object or a list")
    avail, inst = data.get("available") or [], data.get("installed") or []
    if not isinstance(avail, list) or not isinstance(inst, list):
        raise ConfigError("available/installed must be lists")
    return [a for a in avail if isinstance(a, dict)], [i for i in inst if isinstance(i, dict)]


def plugin_conflicts(names, available, installed):
    """{name: {rule: count}} for plugin names outside act."""
    out = {}

    def hit(name, rule):
        if name in names:
            out.setdefault(name, {}).setdefault(rule, 0)
            out[name][rule] += 1

    for a in available:
        name, mkt = str(a.get("name") or "").lower(), a.get("marketplaceName")
        if mkt != ACT:
            hit(name, "other-market")
    for i in installed:
        name, _, mkt = str(i.get("id") or "").lower().partition("@")
        if mkt == SYNCED:
            hit(name, "synced")
        elif mkt and mkt != ACT:
            hit(name, "installed")
    return out


def skill_names(plugins_dir):
    """{leaf name: number of local plugins that have a skill of that name}."""
    sys.path.insert(0, str(ROOT / "plugins" / "core" / "scripts"))
    try:
        from act_elements import scan_plugin_dir
    except ImportError:
        raise ConfigError("element scanner plugins/core/scripts/act_elements.py not importable")
    finally:
        sys.path.pop(0)
    base = Path(plugins_dir)
    if not base.is_dir():
        raise ConfigError("plugins dir not found: %s" % plugins_dir)
    owners = {}
    for d in sorted(p for p in base.iterdir() if p.is_dir()):
        for e in scan_plugin_dir(str(d), d.name):
            if e.get("kind") == "skill":
                owners.setdefault(str(e.get("name")).lower(), set()).add(d.name)
    return {n: len(ps) for n, ps in owners.items()}


def parse_names(raw):
    if raw is None:
        return list(DEFAULT_NAMES)
    names = [n.strip().lower() for n in raw.split(",") if n.strip()]
    if not names:
        raise ConfigError("--names is empty")
    bad = [n for n in names if not NAME_RE.match(n)]
    if bad:
        raise ConfigError("invalid name: %s" % bad[0])
    return list(dict.fromkeys(names))


def main(argv=None):
    ap = argparse.ArgumentParser(description="act plugin/skill name collision check")
    ap.add_argument("--available-json", help="saved `claude plugin list --json --available` output")
    ap.add_argument("--names", help="comma-separated names (default: the role plugin names)")
    ap.add_argument("--plugins-dir", default=str(ROOT / "plugins"), help="local plugins folder for skill-dup")
    a = ap.parse_args(argv)
    try:
        names = parse_names(a.names)
        available, installed = load_listing(a.available_json)
        found = plugin_conflicts(set(names), available, installed)
        dups = skill_names(a.plugins_dir)
    except ConfigError as e:
        print("ERROR %s" % e)
        print("[names] names=0 available=0 installed=0 conflicts=0")
        return 2
    for n in names:
        if dups.get(n, 0) > 1:
            found.setdefault(n, {})["skill-dup"] = dups[n]
    conflicts = 0
    for n in names:
        for rule in ("other-market", "synced", "installed", "skill-dup"):
            if rule in found.get(n, {}):
                print("ERROR %s %s count=%d" % (n, rule, found[n][rule]))
                conflicts += 1
    print("[names] names=%d available=%d installed=%d conflicts=%d"
          % (len(names), len(available), len(installed), conflicts))
    return 1 if conflicts else 0


if __name__ == "__main__":
    sys.exit(main())
