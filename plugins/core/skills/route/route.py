#!/usr/bin/env python
"""core:route: deterministic router from a request to roster slot bindings (REQ-012, REQ-013, REQ-104, REQ-107).

Subcommands
  registry [--from-list FILE] [--refresh] [--out PATH] [--project DIR]
      Enumerate the enabled plugins (`claude plugin list --json`, or a saved copy with --from-list) and their elements
      (skills, agents, workflows, commands) through act_elements.scan_plugin_dir, the one element enumerator (AC-028-2).
      Writes the act-registry.v1 JSON to <project>/.act/route/registry.json (git-ignored; AC-012-4) and prints a summary
      line. Without --refresh and --from-list a cached registry is reused while the install stamp (a hash of the
      config folder's installed_plugins.json, the enabledPlugins settings files and the loose skill and agent files) is
      unchanged, so `claude` is called at most once per session (AC-013-5). A --from-list build marks the stamp as
      "from-list", so a later live call never reuses it. --out - prints the registry JSON to stdout (the summary line
      goes to stderr) and touches no cache. Live mode also lists the loose skills and agents of the config folder and
      of <project>/.claude (marketplaces "user" and "project"); --from-list mode lists only the listed plugins. Loose
      elements are listed but never bound to a slot: a workflow roster needs a plugin:name reference.
      A --project folder must exist (exit 2 otherwise).
  plan --text STR [--stage S [--classified-by session|keyword]] [--to S] [--stack K]... [--files-from FILE] [--role R]
       [--allow MKT]... [--trust act-only|allowlist|installed] [--trust-file F] [--registry-in FILE] [--out PATH]
      Classify the request into a stage, expand the stage's slots, filter and score the registry entries per slot and
      print route.v1 JSON (docs/prd-ecosystem/schemas/route.v1.schema.json). Also writes it to --out (default
      <project>/.act/route/route.json; "-" = stdout only). Exit 3 with {"needsSessionClassification": true} when no
      keyword matches and no --stage was given: the session decides the stage and calls again with --stage.
      --to S spans the plan from the entry stage (classified or --stage) through S in roster `stages` order: the slots of
      every covered stage are planned and the plan carries `stages` (the covered stages, in order). Without --to only the
      entry stage is planned and `stages` is left out (the single-stage plan, byte for byte). --to before the entry
      stage is an input error (exit 2).
  list [--show-external] [--registry-in FILE] [--allow MKT]... [--trust M] [--trust-file F]
      One line per role plugin and runguard: installed | disabled | partial | missing, with the enable command when the
      plugin is installed (config folder plugins/installed_plugins.json) but not enabled and the install command when
      it is missing (AC-030-3). --show-external adds the non-act elements the current trust settings would admit, per
      slot nature.
  enabled
      Prints on | off: ACT_ROUTE=on/off wins, otherwise roster.json defaultEnabled (REQ-107, D-T-17).

Pure functions (no files, no processes): classify, expand, candidates, score, select.
Output follows design 2.4: json.dumps(sort_keys=True, ensure_ascii=False, indent=2) + "\\n", UTF-8, LF. Nothing in the
output carries a time stamp, an absolute path, a user name or a process id; the request text is never echoed.
Exit codes: 0 ok, 1 failed, 2 usage or input error, 3 session classification needed.
Input files (--from-list, --files-from, --registry-in, the trust file) may carry a UTF-8 BOM or be UTF-16 (with a BOM,
or without one when the NUL pattern shows it); JSON inputs must then decode cleanly, --files-from decodes with
replacement (only the ASCII extensions matter) and unquotes git's C-style quoted paths.
Standard library only; every open() of a text file uses encoding="utf-8".
"""
import argparse
import codecs
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

PLUGIN_ROOT = Path(__file__).resolve().parents[2]                   # .../core
sys.path.insert(0, str(PLUGIN_ROOT / "scripts"))
import act_elements  # noqa: E402  (the one element enumerator, AC-028-2)

ROSTER_FILE = PLUGIN_ROOT / "data" / "roster.json"
ELEMENT_TAGS_FILE = PLUGIN_ROOT / "data" / "element-tags.json"
ROUTE_DIR = (".act", "route")
CLI = ["claude", "plugin", "list", "--json"]
CLI_TIMEOUT = 60
MAX_TRUST_BYTES = 65536

ACT = "acx-studio"  # this marketplace (act upstream used "act")
OFFICIAL = "claude-plugins-official"
SYNCED = "synced"
GENERIC = "general-purpose"
LOOSE_MARKETPLACES = ("user", "project")             # registry labels of loose skills and agents (schema contract)
TRUST_MODES = ("act-only", "allowlist", "installed")
TRUST_KEYS = ("mode", "allow", "allowWrite")
DEFAULT_TRUST = {"mode": "allowlist", "allow": [], "allowWrite": []}
WRITE_TOOLS = ("Write", "Edit", "MultiEdit", "NotebookEdit")
INHERITED = ("stage", "kind", "write", "gate", "stackMatch", "select")

# Fallback when plugins/core/data/element-tags.json is absent (design 2.3: generated from docs/taxonomy/taxonomy.json).
ROLES = ("research", "arch", "build", "qa", "review", "docs")
# act naming convention of the stack and object plugins (taxonomy R2, R4): their reviewers and build resolvers serve the
# review and build roles, so `--role review|build` keeps them (ADR-040) even without element-tags.json.
# These name tags feed the role filter only, never a slot selector (_select_tags).
ROLE_NAME_SUFFIXES = (("-reviewer", "review"), ("-build-resolver", "build"))
# stackKeywords keys (taxonomy vocabulary) whose roster slot stack id differs.
STACK_KEY_IDS = {"typescript": "frontend_ts", "react": "frontend_react", "vue": "frontend_vue", "flutter": "dart"}
FROM_LIST_STAMP = "from-list"
MAX_CANDIDATES = 8
FALLBACK_LAYERS = {"core": "foundation", "sdlc": "foundation", "runguard": "foundation"}
FALLBACK_LAYERS.update({r: "role" for r in ROLES})
RUNGUARD = "runguard"
# The plugin names the sdlc and review workflows trust by name alone (their TRUSTED_PLUGINS set, AC-025-2). A workflow sees only
# plugin:name, never the marketplace, so a plugin of another marketplace that carries one of these names is reported in the
# plan's `untrusted` list (handed to the workflows as args.untrusted) and is admitted to a slot only by an explicit allow entry.
WORKFLOW_TRUSTED = frozenset((
    "agentic", "allinone", "arch", "build", "core", "data-db", "design-eng", "dev-toolkit", "docs", "infra-devops",
    "lang-toolkit", "media-docs", "ml", "mobile", "obsidian", "overkill", "qa", "recursive-research", "research",
    "review", "runguard", "sdlc", "security", "web-frontend", "web3", "pr-review-toolkit"))


class InputError(Exception):
    """Usage or input error: exit 2."""


# ---- small I/O helpers ---------------------------------------------------------------------------------------------

def dumps(obj):
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, indent=2) + "\n"


def decode_bytes(data, lenient=False):
    """Text of an input file: UTF-8 (BOM optional) or UTF-16 (BOM, or the NUL pattern of ASCII text without one).

    lenient: undecodable bytes become U+FFFD instead of raising UnicodeDecodeError (ASCII bytes always survive)."""
    errors = "replace" if lenient else "strict"
    if data.startswith(codecs.BOM_UTF8):
        return data[len(codecs.BOM_UTF8):].decode("utf-8", errors)
    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        return data.decode("utf-16", errors)
    if b"\x00" in data:
        # UTF-16 without a BOM: every ASCII character puts a NUL on one side (odd offsets for LE, even for BE); a
        # non-ASCII character puts one on the other side only when its low (or high) byte is 0, which is rare.
        even, odd = data[0::2].count(0), data[1::2].count(0)
        if len(data) % 2 == 0 and odd > 4 * even:
            return data.decode("utf-16-le", errors)
        if len(data) % 2 == 0 and even > 4 * odd:
            return data.decode("utf-16-be", errors)
        raise UnicodeDecodeError("utf-8", data[:1], 0, 1, "NUL bytes in text")
    return data.decode("utf-8", errors)


def read_text_file(path, what, lenient=False):
    """Decoded text of an input file; InputError (exit 2) when it is missing, unreadable or not text."""
    try:
        with open(path, "rb") as f:
            data = f.read()
    except FileNotFoundError:
        raise InputError(f"{what} not found: {Path(path).name}")
    except OSError as e:
        raise InputError(f"{what} not readable: {Path(path).name} ({type(e).__name__})")
    try:
        return decode_bytes(data, lenient)
    except UnicodeDecodeError:
        raise InputError(f"{what} is not UTF-8 or UTF-16 text: {Path(path).name}")


def load_json_file(path, what):
    text = read_text_file(path, what)
    try:
        return json.loads(text)
    except ValueError as e:
        raise InputError(f"{what} is not readable JSON: {Path(path).name} ({type(e).__name__})")


def _is_link(p):
    """True for a symbolic link, and on Windows for any reparse point (a junction included)."""
    try:
        st = os.lstat(p)
    except OSError:
        return False
    if stat.S_ISLNK(st.st_mode):
        return True
    attrs = getattr(st, "st_file_attributes", 0) or 0
    return bool(attrs & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400))


def _norm(p):
    return os.path.normcase(os.path.abspath(str(p)))


def _within(child, parent):
    try:
        return os.path.commonpath([child, parent]) == parent
    except ValueError:
        return False


def check_no_links(path, project=None):
    """Refuse a target when the file, or any existing folder between the project and it, is a link (L4).

    Outside the project only the file itself is checked: the caller chose that folder."""
    target = _norm(path)
    chain = [target]
    if project is not None:
        proj = _norm(project)
        if _within(target, proj):
            cur = os.path.dirname(target)
            while _within(cur, proj) and cur != proj:
                chain.append(cur)
                cur = os.path.dirname(cur)
    for p in chain:
        if _is_link(p):
            raise InputError("refusing to write through a symbolic link or junction: "
                             + (Path(p).name or str(Path(p))))


def write_text(path, text, project=None):
    """Atomic write: a private temp file in the target folder (mkstemp), then os.replace. No link on the way (L4)."""
    path = Path(path)
    check_no_links(path, project)
    path.parent.mkdir(parents=True, exist_ok=True)
    check_no_links(path, project)                     # again, now that the folders exist
    fd, tmp = tempfile.mkstemp(prefix=".route-", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def config_dir():
    """Config folder Claude reads: CLAUDE_CONFIG_DIR when set, otherwise ~/.claude."""
    v = os.environ.get("CLAUDE_CONFIG_DIR")
    return Path(v).expanduser() if v else Path.home() / ".claude"


def route_dir(project):
    return Path(project).joinpath(*ROUTE_DIR)


def check_out_path(out, project):
    """AC-012-4: outputs go under <project>/.act or outside the project, never into tracked project files.

    Both the path as written and the path with links resolved are checked: inside the project either must lie under the
    project's own .act folder (a `.act` folder deeper in the tree does not count)."""
    lex, proj = _norm(out), _norm(project)
    real, rproj = os.path.normcase(os.path.realpath(str(out))), os.path.normcase(os.path.realpath(str(project)))
    for p, root in ((lex, proj), (real, rproj)):
        if _within(p, root) and not (_within(p, os.path.join(root, ".act")) and p != os.path.join(root, ".act")):
            raise InputError("--out must be under the project's .act folder or outside the project")
    return Path(os.path.abspath(str(out)))


def load_roster(path=None):
    r = load_json_file(path or ROSTER_FILE, "roster")
    if not isinstance(r, dict) or not isinstance(r.get("slots"), dict) or not isinstance(r.get("stages"), list):
        raise InputError("roster has no slots/stages")
    return r


def load_element_tags():
    """{plugins: {name: {layer, role}}, elements: {"p:n": [tags]}}; empty maps when the file is absent or broken."""
    try:
        with open(ELEMENT_TAGS_FILE, encoding="utf-8") as f:
            d = json.load(f)
    except (OSError, ValueError):
        d = {}
    plugins = d.get("plugins") if isinstance(d, dict) and isinstance(d.get("plugins"), dict) else {}
    elements = d.get("elements") if isinstance(d, dict) and isinstance(d.get("elements"), dict) else {}
    return {"plugins": plugins, "elements": elements}


def plugin_info(name, marketplace, etags):
    """(layer, role) of an act plugin; (None, None) for any other marketplace."""
    if marketplace != ACT:
        return None, None
    p = etags["plugins"].get(name)
    if isinstance(p, dict):
        role = p.get("role") if isinstance(p.get("role"), str) else None
        return p.get("layer"), role
    layer = FALLBACK_LAYERS.get(name)
    return layer, (name if layer == "role" else None)


# ---- registry (adapter: claude plugin list --json + file scan) -----------------------------------------------------

def read_listing(from_list=None):
    """(items, base_dir): the plugin list as a list of dicts, and the folder relative installPath values resolve against."""
    if from_list:
        text_path = Path(from_list)
        data = load_json_file(text_path, "plugin list")
        base = text_path.resolve().parent
    else:
        exe = shutil.which(CLI[0])
        if not exe:
            raise InputError("claude CLI not found on PATH")
        try:
            p = subprocess.run([exe] + CLI[1:], capture_output=True, timeout=CLI_TIMEOUT, stdin=subprocess.DEVNULL)
        except (OSError, subprocess.TimeoutExpired) as e:
            raise InputError(f"claude plugin list failed: {type(e).__name__}")
        if p.returncode != 0:
            raise InputError(f"claude plugin list exited {p.returncode}")
        out = p.stdout.decode("utf-8", "replace")
        start = out.find("[")
        try:
            data = json.loads(out[start:] if start >= 0 else out)
        except ValueError:
            raise InputError("claude plugin list output is not JSON")
        base = Path.cwd()
    if isinstance(data, dict):
        data = data.get("installed")
    if not isinstance(data, list):
        raise InputError("plugin list must be a JSON array (or an object with installed[])")
    return [x for x in data if isinstance(x, dict)], base


def _str_list(v):
    return sorted({x for x in v if isinstance(x, str) and x}) if isinstance(v, list) else []


def role_name_tags(kind, plugin, name, etags):
    """Role tags of an act agent of a stack or object plugin from its name (ROLE_NAME_SUFFIXES); empty otherwise."""
    if kind != "agent" or plugin_info(plugin, ACT, etags)[0] in ("role", "foundation"):
        return set()
    return {role for suffix, role in ROLE_NAME_SUFFIXES if name.endswith(suffix)}


def element_entry(kind, plugin, name, marketplace, version, path, etags, synced):
    """One registry entry for an element file (frontmatter tags/tools; workflow meta tags)."""
    tags, tools = [], None
    if kind == "workflow":
        meta = act_elements.workflow_meta(path) or {}
        tags = _str_list(meta.get("tags"))
        tools = []                                    # a workflow runs its own agents: no tool restriction to read
        omitted = True
    else:
        fm = act_elements.read_frontmatter(os.path.join(path, "SKILL.md") if kind == "skill" else path)
        tags = _str_list(fm.get("tags"))
        tools = fm.get("tools")
        omitted = tools is None
        tools = _str_list(tools) if tools is not None else []
    if marketplace == ACT and plugin:
        tags = sorted(set(tags) | set(_str_list(etags["elements"].get(f"{plugin}:{name}"))) | role_name_tags(
            kind, plugin, name, etags))
    return {"kind": kind, "name": name, "plugin": plugin, "marketplace": marketplace, "version": version,
            "enabled": True, "synced": synced, "tags": tags, "tools": tools, "toolsOmitted": omitted}


def _entry_key(e):
    return (e["kind"], e["plugin"], e["name"], e["marketplace"])


def install_set_hash(plugins):
    """sha256 of the sorted name@marketplace@version lines of the enabled plugins (AC-012-3)."""
    lines = sorted(f"{p['name']}@{p['marketplace']}@{p['version']}" for p in plugins)
    return hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()


def build_registry(items, base, loose_dirs=(), etags=None):
    """act-registry.v1 object from plugin-list items. Disabled plugins are left out (AC-012-1)."""
    etags = etags or load_element_tags()
    plugins, entries = [], []
    for it in items:
        pid = it.get("id")
        if not isinstance(pid, str) or "@" not in pid or it.get("enabled") is not True:
            continue
        name, mkt = pid.rsplit("@", 1)
        version = it.get("version") if isinstance(it.get("version"), str) else ""
        synced = mkt == SYNCED
        plugins.append({"name": name, "marketplace": mkt, "version": version})
        entries.append({"kind": "plugin", "name": name, "plugin": name, "marketplace": mkt, "version": version,
                        "enabled": True, "synced": synced, "tags": [], "tools": [], "toolsOmitted": False})
        loc = it.get("readFromFolder") or it.get("installPath")
        if not isinstance(loc, str) or not loc:
            continue
        pdir = Path(loc)
        if not pdir.is_absolute():
            pdir = base / pdir
        for el in act_elements.scan_plugin_dir(str(pdir), name):
            if el["kind"] in act_elements.ELEMENT_KINDS:
                entries.append(element_entry(el["kind"], name, el["name"], mkt, version,
                                             os.path.join(str(pdir), el["path"]), etags, synced))
    for mkt, d in loose_dirs:
        for el in act_elements.scan_plugin_dir(str(d), ""):  # listed only: never a slot candidate (see trusted)
            if el["kind"] in ("skill", "agent"):
                entries.append(element_entry(el["kind"], "", el["name"], mkt, "", os.path.join(str(d), el["path"]),
                                             etags, False))
    entries.sort(key=_entry_key)
    return {"version": 1, "exhaustive": True, "installSetHash": install_set_hash(plugins), "entries": entries}


def loose_dirs(project):
    return [(LOOSE_MARKETPLACES[0], config_dir()), (LOOSE_MARKETPLACES[1], Path(project) / ".claude")]


def _loose_files(d):
    """(relative path, size, mtime_ns) of the files a loose scan reads: skills/<n>/SKILL.md and agents/*.md."""
    out = []
    for el in act_elements.scan_plugin_dir(str(d), ""):
        if el["kind"] not in ("skill", "agent"):
            continue
        rel = el["path"] + ("/SKILL.md" if el["kind"] == "skill" else "")
        try:
            st = os.stat(os.path.join(str(d), rel))
            out.append((rel, st.st_size, st.st_mtime_ns))
        except OSError:
            out.append((rel, -1, -1))
    return sorted(out)


def install_stamp(project):
    """Hash of the files whose change means the registry may have changed (no claude call): the install and settings
    files, and the loose skill and agent files of the config folder and of <project>/.claude (added, removed, edited)."""
    h = hashlib.sha256()
    cfg = config_dir()
    for p in (cfg / "plugins" / "installed_plugins.json", cfg / "settings.json",
              Path(project) / ".claude" / "settings.json", Path(project) / ".claude" / "settings.local.json"):
        try:
            h.update(p.read_bytes())
        except OSError:
            h.update(b"-")
        h.update(b"\0")
    for mkt, d in loose_dirs(project):
        h.update(json.dumps([mkt, _loose_files(d)]).encode("utf-8"))
        h.update(b"\0")
    return h.hexdigest()


def _valid_entry(e):
    return isinstance(e, dict) and all(isinstance(e.get(k), str) for k in ("kind", "name", "plugin", "marketplace")) \
        and bool(e["name"]) and bool(e["marketplace"])


def _valid_registry(reg):
    return isinstance(reg, dict) and reg.get("version") == 1 and isinstance(reg.get("entries"), list) \
        and isinstance(reg.get("installSetHash"), str) and all(_valid_entry(e) for e in reg["entries"])


def ensure_registry(project, from_list=None, refresh=False, out=None):
    """(registry, cached?) — reuse <project>/.act/route/registry.json while the install stamp is unchanged.

    A --from-list build writes the stamp FROM_LIST_STAMP, which no live stamp equals, so a later live call rebuilds
    instead of reusing a registry of plugins that may not be installed. out "-": build only, no cache read or write."""
    to_stdout = out == "-"
    if not to_stdout:
        out = check_out_path(out, project) if out else route_dir(project) / "registry.json"
        stamp_file = out.with_name(out.name + ".stamp")
    stamp = None
    if not from_list:
        stamp = install_stamp(project)
        if not refresh and not to_stdout and out.is_file():
            try:
                with open(stamp_file, encoding="utf-8") as f:
                    same = f.read().strip() == stamp
                with open(out, encoding="utf-8") as f:
                    reg = json.load(f)
            except (OSError, ValueError):
                same, reg = False, None
            if same and _valid_registry(reg):
                return reg, True
    items, base = read_listing(from_list)
    loose = loose_dirs(project) if not from_list else []
    reg = build_registry(items, base, loose)
    if to_stdout:
        return reg, False
    write_text(out, dumps(reg), project)
    write_text(stamp_file, (stamp if stamp is not None else FROM_LIST_STAMP) + "\n", project)
    return reg, False


def load_registry(path):
    reg = load_json_file(path, "registry")
    if not _valid_registry(reg):
        raise InputError("registry is not act-registry.v1")
    return reg


# ---- trust (REQ-104, design 2.7) -----------------------------------------------------------------------------------

def read_trust_file(path):
    """(trust dict or None, warnings). Missing file -> (None, []). Anything invalid -> (None, ["trust-file-invalid"])."""
    p = Path(path)
    if not p.exists():
        return None, []
    try:
        if p.is_symlink() or not p.is_file() or p.stat().st_size > MAX_TRUST_BYTES:
            raise ValueError("not a small regular file")
        with open(p, "rb") as f:
            d = json.loads(decode_bytes(f.read()))          # a UTF-8 BOM or UTF-16 (Windows editors) is accepted
        if not isinstance(d, dict) or set(d) - set(TRUST_KEYS) or d.get("mode", "allowlist") not in TRUST_MODES:
            raise ValueError("shape")
        for k in ("allow", "allowWrite"):
            v = d.get(k, [])
            if not isinstance(v, list) or not all(isinstance(x, str) and x for x in v):
                raise ValueError(k)
    except (OSError, ValueError):
        return None, ["trust-file-invalid"]
    return {"mode": d.get("mode", "allowlist"), "allow": sorted(set(d.get("allow", []))),
            "allowWrite": sorted(set(d.get("allowWrite", [])))}, []


def resolve_trust(trust_file=None, flag_mode=None, flag_allow=()):
    """Effective trust: user file (never project files, AC-104-3) merged with this run's flags."""
    path = Path(trust_file) if trust_file else config_dir() / "act" / "route-trust.json"
    filed, warnings = read_trust_file(path)
    trust = dict(filed) if filed else dict(DEFAULT_TRUST)
    source = "user-file" if filed else "default"
    if flag_mode:
        trust["mode"] = flag_mode
    if flag_allow:
        trust["allow"] = sorted(set(trust["allow"]) | set(flag_allow))
    if flag_mode or flag_allow:
        source = "flag"
    return {"trust": trust, "source": source, "warnings": warnings}


# The reference form the sdlc workflows accept in args.roster (ROSTER_REF_RE in plugins/sdlc/workflows/*.js): a
# reference outside it makes a workflow drop the whole roster, so the router never emits one.
ROSTER_REF_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*:[A-Za-z0-9][A-Za-z0-9_.-]*")


def trust_tier(entry):
    """0 act, 1 official, 2 external (another marketplace, or synced)."""
    if entry.get("synced"):
        return 2
    m = entry.get("marketplace")
    return 0 if m == ACT else 1 if m == OFFICIAL else 2


def name_collision(entry):
    """True for an element of a plugin from outside act and the official marketplace whose name is one the workflows trust."""
    return trust_tier(entry) == 2 and entry.get("plugin") in WORKFLOW_TRUSTED


def untrusted_names(registry):
    """Sorted plugin names that collide with WORKFLOW_TRUSTED (route.v1 `untrusted`, handed on as args.untrusted)."""
    return sorted({e.get("name") for e in registry.get("entries", [])
                   if isinstance(e, dict) and e.get("kind") == "plugin" and e.get("enabled") is True
                   and trust_tier(e) == 2 and e.get("name") in WORKFLOW_TRUSTED})


def trusted(entry, slot, trust):
    """Design 2.7 matrix: slot nature (write / read blocks / read none-advisory) x mode.

    A name collision (name_collision) is never admitted by mode "installed" alone: only an explicit allow entry admits it.
    A loose element (no plugin; marketplace label user or project) is never admitted: the sdlc workflows accept only
    plugin:name references in args.roster, so one bare name would make them drop the whole roster. This also keeps an
    `allow` entry for a real marketplace named "user" or "project" from admitting the loose elements. For the same
    reason an element whose plugin:name reference does not match the workflows' ROSTER_REF_RE (a plugin named " ",
    "foo bar" or "_foo") is never admitted either."""
    if not entry.get("plugin") or not isinstance(entry.get("name"), str) \
            or not ROSTER_REF_RE.fullmatch(ref_of(entry)):
        return False
    tier = trust_tier(entry)
    mode = trust["mode"]
    if mode == "act-only":
        return tier == 0
    if tier < 2:
        return True
    mkt = SYNCED if entry.get("synced") else entry.get("marketplace")
    if slot.get("write"):
        return mkt in trust["allowWrite"]
    if slot.get("gate") == "blocks" or name_collision(entry):
        return mkt in trust["allow"]
    return mode == "installed" or mkt in trust["allow"]


# ---- pure routing functions (design 2.5) ---------------------------------------------------------------------------

def _word_hit(word, low):
    """ASCII word (or words joined by space or -) as a whole word of low, plus an English inflection s|es|ed|ing
    ('tests', 'reviews', 'designed'); 'latest' never matches 'test'. Any other word: substring (Korean particles)."""
    k = word.lower()
    if re.fullmatch(r"[a-z0-9][a-z0-9 -]*", k):
        return re.search(r"(?<![a-z0-9])" + re.escape(k) + r"(?:s|es|ed|ing)?(?![a-z0-9])", low) is not None
    return k in low


def _kw_hit(kw, low):
    return _word_hit(kw, low)


def classify(text, keywords):
    """The first keyword item whose match list hits the text (case-insensitive), or None."""
    low = (text or "").lower()
    for item in keywords or []:
        if isinstance(item, dict) and any(isinstance(k, str) and k and _kw_hit(k, low) for k in item.get("match", [])):
            return item
    return None


def slot_def(roster, sid):
    """Effective slot definition: a child inherits its parent's six fields; default falls back to the parent's."""
    slots = roster["slots"]
    s = slots.get(sid)
    if not isinstance(s, dict):
        return None
    if "parent" not in s:
        return dict(s)
    p = slots.get(s["parent"]) or {}
    d = {k: p.get(k) for k in INHERITED if k in p}
    d["parent"] = s["parent"]
    d["stack"] = s.get("stack")
    d["default"] = s.get("default") if s.get("default") is not None else p.get("default")
    return d


def _child_id(sid, stack):
    base, kind = sid.split("/", 1)
    return f"{base}.{stack}/{kind}"


def expand(stage, stacks, roster, extra=()):
    """Slot instances [{id, def, stack}] of a stage: parentless slots of the stage plus `extra`, stack-expanded."""
    slots = roster["slots"]
    tops = sorted({sid for sid, s in slots.items() if isinstance(s, dict) and "parent" not in s and s.get("stage") == stage}
                  | {sid for sid in extra if sid in slots and "parent" not in slots[sid]})
    out = {}
    for sid in tops:
        d = slot_def(roster, sid)
        mode = d.get("stackable")
        if mode in ("replace", "lane") and stacks:
            for s in stacks:
                cid = _child_id(sid, s)
                if cid in slots:
                    out[cid] = {"id": cid, "def": slot_def(roster, cid), "stack": s}
                else:
                    pd = dict(d)
                    pd["parent"] = sid
                    out[cid] = {"id": cid, "def": pd, "stack": s}
        elif mode == "lane":
            continue
        else:
            out[sid] = {"id": sid, "def": d, "stack": None}
    return [out[k] for k in sorted(out)]


def _tokens(entry):
    return {t for t in re.split(r"[-_.\s]+", entry.get("name", "").lower()) if t} | \
        {t.lower() for t in entry.get("tags") or []}


def stack_labels(entry, stack_keywords, known_stacks):
    """Stacks an element is bound to: stackKeywords hits (key and keyword) and tokens naming a roster slot stack."""
    toks = _tokens(entry)
    labels = set()
    for key, kws in (stack_keywords or {}).items():
        hit = {k.lower() for k in kws if isinstance(k, str)} & toks
        if hit:
            labels |= hit | {key.lower()}
    return labels | (toks & known_stacks)


def _stack_aliases(stack):
    """A roster stack id, its _ parts and the stackKeywords key that names it (frontend_ts <- typescript, dart <-
    flutter), so typescript-* and flutter-* elements match their lanes."""
    return {stack} | {p for p in stack.split("_") if p} | {k for k, v in STACK_KEY_IDS.items() if v == stack}


def roster_stack_ids(roster):
    return {s["stack"] for s in roster["slots"].values() if isinstance(s, dict) and isinstance(s.get("stack"), str)}


def normalize_stacks(values, roster):
    """(stack ids, unknown) of --stack values: trimmed, lower case, '-' and ' ' as '_', then a roster stack id as is, a
    stackKeywords key or keyword mapped to its roster id (Java -> java, spring -> java, typescript -> frontend_ts,
    django -> python_django). A value with no roster stack is kept (lower case) and reported in unknown."""
    ids = roster_stack_ids(roster)
    kw = roster.get("stackKeywords") if isinstance(roster.get("stackKeywords"), dict) else {}
    out, unknown = set(), []
    for v in values or []:
        k = re.sub(r"[\s-]+", "_", v.strip().lower()) if isinstance(v, str) else ""
        if not k:
            continue
        cand = k if k in ids else STACK_KEY_IDS.get(k) if STACK_KEY_IDS.get(k) in ids else None
        if cand is None:
            for key in sorted(kw):
                words = {w.lower() for w in kw[key] if isinstance(w, str)} if isinstance(kw[key], list) else set()
                key = key.lower()
                if k != key and k not in words:
                    continue
                for c in (f"{key}_{k}", key, STACK_KEY_IDS.get(key)):
                    if c in ids:
                        cand = c
                        break
                if cand:
                    break
        if cand is None:
            cand = k
            unknown.append(k)
        out.add(cand)
    return out, sorted(set(unknown))


def known_stacks(roster):
    out = set()
    for s in roster["slots"].values():
        if isinstance(s, dict) and isinstance(s.get("stack"), str):
            out |= _stack_aliases(s["stack"])
    return out


def ref_of(entry):
    return f"{entry['plugin']}:{entry['name']}" if entry.get("plugin") else entry["name"]


def _ctx_role(entry, ctx):
    return ctx["roles"].get((entry.get("plugin"), entry.get("marketplace")))


def _select_tags(entry, ctx):
    """Tags that count toward a slot selector (select.tags). A role tag an act stack or object element carries only by
    its name (role_name_tags) serves the --role filter alone (ADR-040): it says which role the element belongs to, not
    which slot it fits, so it never makes, for example, every *-build-resolver a candidate of the stack-neutral build-fix
    slot (a C++ resolver for a build failure with no stack). The same tag from element-tags.json still counts."""
    tags = set(entry.get("tags") or [])
    plugin, name = entry.get("plugin"), entry.get("name")
    if entry.get("marketplace") != ACT or not plugin or not isinstance(name, str):
        return tags
    etags = ctx.get("etags")
    if etags is None:
        etags = ctx["etags"] = load_element_tags()
    named = role_name_tags(entry.get("kind"), plugin, name, etags)
    return tags - (named - set(_str_list(etags["elements"].get(f"{plugin}:{name}"))))


def _quality(entry, sel_tags, role, ctx):
    """0 plugin role in the selector, 1 selector tags all present, 2 name only (or exempt)."""
    if role and role in sel_tags:
        return 0
    eff = _select_tags(entry, ctx) | ({role} if role else set())
    if sel_tags and set(sel_tags) <= eff:
        return 1
    return 2


def score(entry, inst, ctx):
    d = inst["def"]
    ref = ref_of(entry)
    role = _ctx_role(entry, ctx)
    sel_tags = list((d.get("select") or {}).get("tags") or [])
    binding = 0 if ref == d.get("default") else 1
    spec = 0
    if inst["stack"]:
        labels = stack_labels(entry, ctx["stackKeywords"], ctx["knownStacks"])
        spec = 0 if labels & _stack_aliases(inst["stack"]) else 1
    return [binding, trust_tier(entry), _quality(entry, sel_tags, role, ctx), spec, ref]


def _matches(entry, inst, ctx):
    d = inst["def"]
    sel = d.get("select") or {}
    role = _ctx_role(entry, ctx)
    eff = _select_tags(entry, ctx) | ({role} if role else set())
    if not set(sel.get("tags") or []) <= eff:
        return False
    names = [n.lower() for n in sel.get("nameAny") or [] if isinstance(n, str)]
    if names and not any(_word_hit(n, entry.get("name", "").lower()) for n in names):
        return False
    if inst["stack"]:
        labels = stack_labels(entry, ctx["stackKeywords"], ctx["knownStacks"])
        if labels & _stack_aliases(inst["stack"]):
            return True
        return d.get("stackMatch") == "or-neutral" and not labels
    return True


def candidates(inst, registry, ctx):
    """Entries passing F-active, F-kind, F-trust, F-role, F-write and F-match (the slot default skips F-match)."""
    d = inst["def"]
    out = []
    for e in registry.get("entries", []):
        if not isinstance(e, dict) or e.get("enabled") is not True or e.get("kind") != d.get("kind"):
            continue
        if not trusted(e, d, ctx["trust"]):
            continue
        if ctx["role"]:
            if _ctx_role(e, ctx) != ctx["role"] and ctx["role"] not in (e.get("tags") or []):
                continue
        if d.get("write") and not (e.get("toolsOmitted") is True or set(e.get("tools") or []) & set(WRITE_TOOLS)):
            continue
        if ref_of(e) != d.get("default") and not _matches(e, inst, ctx):
            continue
        out.append(e)
    scored = sorted(((score(e, inst, ctx), e) for e in out), key=lambda x: x[0])
    seen, res = set(), []
    for sc, e in scored:
        if sc[-1] in seen:
            continue
        seen.add(sc[-1])
        res.append({"ref": sc[-1], "score": sc})
    return res[: ctx["maxCandidates"]]


def _is_security(d):
    return d.get("gate") == "blocks" and "security" in ((d.get("select") or {}).get("tags") or [])


def stage_span(stages, entry, to=None):
    """Stages from entry through `to` in roster order ([entry] when to is None). InputError when to comes first."""
    if to is None or to == entry:
        return [entry]
    i, j = stages.index(entry), stages.index(to)
    if j < i:
        raise InputError(f"--to {to} comes before the entry stage {entry}")
    return stages[i:j + 1]


def select(ctx, registry, roster):
    """route.v1 body (without schema/installSetHash) for an already classified request.

    ctx["span"] (optional) lists the covered stages; every stage's slots are planned, rows sorted by id."""
    span = ctx.get("span") or [ctx["stage"]]
    if len(span) == 1:
        insts = expand(span[0], ctx["stacks"], roster, ctx["extraSlots"])
    else:
        byid = {}
        for st in span:
            for inst in expand(st, ctx["stacks"], roster, ctx["extraSlots"]):
                byid.setdefault(inst["id"], inst)
        insts = [byid[k] for k in sorted(byid)]
    slots, degraded, binding_map = [], [], {}
    for inst in insts:
        d = inst["def"]
        wanted = d.get("default")
        row = {"id": inst["id"], "stack": inst["stack"], "kind": d.get("kind"), "gate": d.get("gate"),
               "write": bool(d.get("write")), "chosen": None, "binding": None, "candidates": [],
               "degraded": None, "coverageGap": False}
        if wanted == GENERIC:
            row.update(chosen=GENERIC, binding=0)            # intended generic slot: not a degradation
            slots.append(row)
            continue
        cands = candidates(inst, registry, ctx)
        row["candidates"] = cands
        if cands:
            row["chosen"] = cands[0]["ref"]
            row["binding"] = cands[0]["score"][0]
        else:
            row["degraded"] = {"wanted": wanted, "used": GENERIC, "via": "registry"}
            row["coverageGap"] = _is_security(d)
            degraded.append({"slot": inst["id"], "wanted": wanted, "used": GENERIC, "via": "registry"})
        binding_map[inst["id"]] = row["chosen"]
        slots.append(row)
    degraded.sort(key=lambda x: x["slot"])
    return {"slots": slots, "degraded": degraded, "roster": binding_map}


# ---- stacks from files ---------------------------------------------------------------------------------------------

def _glob_re(glob):
    out, i = "", 0
    while i < len(glob):
        if glob.startswith("**/", i):
            out += r"(?:.*/)?"
            i += 3
        elif glob[i] == "*":
            out += r"[^/]*"
            i += 1
        elif glob[i] == "?":
            out += r"[^/]"
            i += 1
        else:
            out += re.escape(glob[i])
            i += 1
    return re.compile(out + r"\Z", re.IGNORECASE)        # Upper.JAVA, UserMapper.XML


_C_ESCAPES = {"a": 7, "b": 8, "t": 9, "n": 10, "v": 11, "f": 12, "r": 13, '"': 34, "\\": 92}


def unquote_git_path(p):
    """git's C-style quoted path ("src/\\355\\225\\234.java", core.quotePath) -> the path; other text unchanged."""
    if len(p) < 2 or p[0] != '"' or p[-1] != '"':
        return p
    s, buf, i = p[1:-1], bytearray(), 0
    while i < len(s):
        c = s[i]
        if c == "\\" and i + 1 < len(s):
            n = s[i + 1]
            if re.fullmatch(r"[0-7]{3}", s[i + 1:i + 4]):
                buf.append(int(s[i + 1:i + 4], 8) & 0xFF)
                i += 4
                continue
            if n in _C_ESCAPES:
                buf.append(_C_ESCAPES[n])
                i += 2
                continue
        buf += c.encode("utf-8")
        i += 1
    return buf.decode("utf-8", "replace")


def stacks_from_files(paths, stack_by_path):
    """First matching stackByPath rule per file (review.js classification order). Globs ignore case; git's quoted
    paths are unquoted first."""
    rules = [(_glob_re(r["glob"]), r["stack"]) for r in stack_by_path or []
             if isinstance(r, dict) and isinstance(r.get("glob"), str) and isinstance(r.get("stack"), str)]
    out = set()
    for p in paths:
        p = unquote_git_path(p.strip()).replace("\\", "/")
        if not p:
            continue
        for rx, st in rules:
            if rx.match(p):
                out.add(st)
                break
    return out


# ---- subcommands ---------------------------------------------------------------------------------------------------

def _context(roster, registry, trust_info, stage, stacks, role, extra):
    etags = load_element_tags()
    roles = {}
    for e in registry.get("entries", []):
        if isinstance(e, dict) and e.get("kind") == "plugin":
            roles[(e.get("name"), e.get("marketplace"))] = plugin_info(e.get("name"), e.get("marketplace"), etags)[1]
    return {"stage": stage, "stacks": sorted(stacks), "role": role, "extraSlots": list(extra),
            "trust": trust_info["trust"], "roles": roles, "etags": etags, "stackKeywords": roster.get("stackKeywords") or {},
            "knownStacks": known_stacks(roster), "maxCandidates": max_candidates(roster)}


def max_candidates(roster):
    """roster limits.maxCandidates: an integer 1..8 (bool, float, string or out of range is an input error); 8 when
    absent."""
    limits = roster.get("limits") if isinstance(roster.get("limits"), dict) else {}
    if "maxCandidates" not in limits:
        return MAX_CANDIDATES
    v = limits["maxCandidates"]
    if type(v) is not int or not 1 <= v <= MAX_CANDIDATES:
        raise InputError(f"roster limits.maxCandidates must be an integer from 1 to {MAX_CANDIDATES}")
    return v


def _registry_for(args, project):
    if args.registry_in:
        return load_registry(args.registry_in)
    return ensure_registry(project)[0]


def _project(args):
    """--project (must be an existing folder: a typo must not create a new tree) or the current folder."""
    if args.project and not Path(args.project).is_dir():
        raise InputError("--project is not an existing folder")
    return Path(args.project or os.getcwd())


def _warn_trust(tinfo):
    for w in tinfo["warnings"]:
        print(f"[core:route] warning {w}: the user trust file was ignored, default trust applies", file=sys.stderr)


def cmd_registry(args):
    project = _project(args)
    reg, cached = ensure_registry(project, args.from_list, args.refresh, args.out)
    plugins = sum(1 for e in reg["entries"] if e.get("kind") == "plugin")
    line = (f"[core:route] registry {'cached' if cached else 'built'}: plugins {plugins}, "
            f"entries {len(reg['entries'])}, installSetHash {reg['installSetHash'][:12]}")
    if args.out == "-":
        sys.stdout.write(dumps(reg))
        print(line, file=sys.stderr)
    else:
        print(line)
    return 0


def cmd_plan(args):
    project = _project(args)
    roster = load_roster(args.roster)
    max_candidates(roster)
    stages = [s for s in roster["stages"] if isinstance(s, str)]
    extra = []
    if args.to is not None and args.to not in stages:
        raise InputError(f"--to must be one of {', '.join(stages)}")
    if args.stage:
        if args.stage not in stages:
            raise InputError(f"--stage must be one of {', '.join(stages)}")
        stage, by = args.stage, args.classified_by or "session"
    else:
        item = classify(args.text, roster.get("keywords"))
        if item is None:
            sys.stdout.write(dumps({"needsSessionClassification": True}))
            return 3
        stage, by = item.get("stage"), "keyword"
        extra = [s for s in item.get("slots") or [] if isinstance(s, str)]
        if stage not in stages:
            raise InputError("roster keyword item names an unknown stage")
    span = stage_span(stages, stage, args.to)
    stacks, unknown = normalize_stacks(args.stack, roster)
    for k in unknown:
        print(f"[core:route] warning: --stack {k} is not a roster stack; its lane has no default binding",
              file=sys.stderr)
    if args.files_from:
        # PowerShell 5.1 `>` writes UTF-16 with a BOM; a cp949 list decodes with replacement (the extensions are ASCII)
        text = read_text_file(args.files_from, "--files-from", lenient=True)
        stacks |= stacks_from_files(text.splitlines(), roster.get("stackByPath"))
    registry = _registry_for(args, project)
    tinfo = resolve_trust(args.trust_file, args.trust, args.allow or ())
    _warn_trust(tinfo)
    ctx = _context(roster, registry, tinfo, stage, stacks, args.role, extra)
    ctx["span"] = span
    body = select(ctx, registry, roster)
    route = {"schema": "route.v1", "installSetHash": registry["installSetHash"], "classifiedBy": by,
             "stage": stage, "stacks": ctx["stacks"], "role": args.role, "trust": tinfo["trust"]["mode"],
             "trustSource": tinfo["source"], "trustWarnings": sorted(tinfo["warnings"])}
    route.update(body)
    if args.to is not None:
        route["stages"] = span
    untrusted = untrusted_names(registry)
    if untrusted:
        route["untrusted"] = untrusted
    text = dumps(route)
    if args.out != "-":
        write_text(check_out_path(args.out, project) if args.out else route_dir(project) / "route.json", text, project)
    sys.stdout.write(text)
    return 0


def installed_plugin_ids():
    """name@marketplace keys of <config>/plugins/installed_plugins.json (installed, enabled or not); empty if unreadable."""
    try:
        with open(config_dir() / "plugins" / "installed_plugins.json", "rb") as f:
            d = json.loads(decode_bytes(f.read()))
    except (OSError, ValueError):
        return set()
    plugins = d.get("plugins") if isinstance(d, dict) else None
    return {k for k in plugins if isinstance(k, str)} if isinstance(plugins, dict) else set()


def cmd_list(args):
    project = _project(args)
    registry = _registry_for(args, project)
    enabled = {(e.get("name"), e.get("marketplace")) for e in registry["entries"]
               if isinstance(e, dict) and e.get("kind") == "plugin" and e.get("enabled") is True}
    installed = installed_plugin_ids()
    lines = []
    for r in ROLES:
        if (r, ACT) in enabled:
            lines.append(f"role {r} installed")
            continue
        if f"{r}@{ACT}" in installed:
            lines.append(f"role {r} disabled  claude plugin enable {r}@{ACT}")
            continue
        n = sum(1 for e in registry["entries"] if isinstance(e, dict) and e.get("kind") != "plugin"
                and e.get("enabled") is True and r in (e.get("tags") or []))
        if n:
            lines.append(f"role {r} partial ({n} elements tagged {r} in other plugins)  claude plugin install {r}@{ACT}")
        else:
            lines.append(f"role {r} missing  claude plugin install {r}@{ACT}")
    if (RUNGUARD, ACT) in enabled:
        lines.append(f"foundation {RUNGUARD} installed")
    elif f"{RUNGUARD}@{ACT}" in installed:
        lines.append(f"foundation {RUNGUARD} disabled  claude plugin enable {RUNGUARD}@{ACT}  then /{RUNGUARD}:enable")
    else:
        lines.append(f"foundation {RUNGUARD} missing  claude plugin install {RUNGUARD}@{ACT}  then /{RUNGUARD}:enable")
    if args.show_external:
        tinfo = resolve_trust(args.trust_file, args.trust, args.allow or ())
        _warn_trust(tinfo)
        natures =(("read-advisory", {"write": False, "gate": "advisory"}),
                   ("read-blocks", {"write": False, "gate": "blocks"}),
                   ("write", {"write": True, "gate": "none"}))
        ext = sorted((ref_of(e), e["kind"], e) for e in registry["entries"]
                     if isinstance(e, dict) and e.get("kind") != "plugin" and e.get("enabled") is True
                     and trust_tier(e) == 2)
        lines.append(f"trust {tinfo['trust']['mode']} source {tinfo['source']}"
                     + ("".join(f" warning {w}" for w in tinfo["warnings"])))
        for ref, kind, e in ext:
            ok = [n for n, s in natures if trusted(e, s, tinfo["trust"])]
            if ok:
                lines.append(f"external {kind} {ref} admitted: {', '.join(ok)}")
    sys.stdout.write("\n".join(lines) + "\n")
    return 0


def route_enabled(env, roster):
    v = env.get("ACT_ROUTE")
    if isinstance(v, str) and v.strip().lower() in ("on", "off"):
        return v.strip().lower()
    return "on" if isinstance(roster, dict) and roster.get("defaultEnabled") is True else "off"


def cmd_enabled(args):
    try:
        roster = load_roster(args.roster)
    except InputError:
        roster = None
    print(route_enabled(os.environ, roster))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(prog="route.py", description="core:route deterministic router")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def common(p):
        p.add_argument("--project", help="project folder (default: current folder)")
        p.add_argument("--roster", help=argparse.SUPPRESS)

    def trust_opts(p):
        p.add_argument("--allow", action="append", metavar="MKT", help="admit this marketplace for this run")
        p.add_argument("--trust", choices=TRUST_MODES, help="trust mode for this run")
        p.add_argument("--trust-file", help="user trust file (default <config>/act/route-trust.json)")
        p.add_argument("--registry-in", help="read this registry instead of building one")

    p = sub.add_parser("registry", help="build or reuse the installed-element registry")
    common(p)
    p.add_argument("--from-list", help="saved `claude plugin list --json` output")
    p.add_argument("--refresh", action="store_true", help="rebuild even when the cache is current")
    p.add_argument("--out", help="registry path (default <project>/.act/route/registry.json, - = stdout only)")
    p.set_defaults(func=cmd_registry)

    p = sub.add_parser("plan", help="route a request to slot bindings (route.v1)")
    common(p)
    trust_opts(p)
    p.add_argument("--text", required=True)
    p.add_argument("--stage")
    p.add_argument("--classified-by", choices=("session", "keyword"))
    p.add_argument("--to", help="last stage of the plan (roster stages order; default: the entry stage only)")
    p.add_argument("--stack", action="append")
    p.add_argument("--files-from")
    p.add_argument("--role", choices=ROLES)
    p.add_argument("--out", help="route.json path (default <project>/.act/route/route.json, - = stdout only)")
    p.set_defaults(func=cmd_plan)

    p = sub.add_parser("list", help="role plugins installed / partial / missing")
    common(p)
    trust_opts(p)
    p.add_argument("--show-external", action="store_true")
    p.set_defaults(func=cmd_list)

    p = sub.add_parser("enabled", help="print on|off (ACT_ROUTE, roster defaultEnabled)")
    common(p)
    p.set_defaults(func=cmd_enabled)

    args = ap.parse_args(argv)
    if getattr(args, "classified_by", None) and not getattr(args, "stage", None):
        ap.error("--classified-by needs --stage")
    try:
        return args.func(args)
    except InputError as e:
        print(f"[core:route] {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
