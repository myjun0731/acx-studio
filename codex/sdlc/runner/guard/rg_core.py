"""runguard core port: switches, config load (read only), clamping, project root, act directory state, effective
breaker mode and fixed template rendering.

Contract (design 2.16):
- No file writes. Content reads: <act>/runguard.json, <act>/config.json, <act>/freeze.json, <act>/claims.json and
  <act>/registry.json (read_act_file, 64 KB) and the user-level trust list <home>/.config/act/runguard-trusted.txt only. Metadata:
  os.path.realpath, os.lstat, os.path.isfile, os.path.isdir.
- Trust boundary: <act>/config.json lives in the project and may come from an untrusted clone. When load_config is
  given env, settings that weaken the gate or fake breaker signals (gate.ruleActions "off", gate.allowPaths,
  gate.escalateAskModes, signals.*) or relax freeze/claims (freeze.action "ask", freeze.strict false, claims.mode
  values in _CLAIMS_RELAXED) are honoured only for a config the user trusts (see config_trusted); otherwise they are dropped and
  reported as "untrusted.<key>" warning keys.
- Environment and working directory are arguments (env Mapping, cwd str); this module never reads process state.
- No function raises: OSError, ValueError and JSON errors are handled inside and mapped to safe results.
- Imports no other rg_* module.
"""
import json, os, re, stat, hashlib, ntpath, posixpath

ACT_DEFAULT = ".act"
MARKER = "runguard.json"
CONFIG = "config.json"
MARKER_VERSION = 1  # runguard.json marker format (state.json has its own version in rg_runs)
MAX_READ = 1048576
SHA_NONE = "00000000"
TRUST_FILE = (".config", "act", "runguard-trusted.txt")
ENV_TRUST_ALL = "RUNGUARD_TRUST_PROJECT_CONFIG"
ENV_TRUSTED = "RUNGUARD_TRUSTED_CONFIG"
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

W_DIR_INVALID = "W_DIR_INVALID"
W_DIR_ESCAPE = "W_DIR_ESCAPE"

_DIR_RE = re.compile(r"^[A-Za-z0-9._-]{1,32}(/[A-Za-z0-9._-]{1,32}){0,2}$")
_KEY_RE = re.compile(r"^[A-Za-z0-9_]{1,40}$")
MODES = ("off", "observe", "block")
SIGNAL_IDS = ("testsPass", "buildOk", "lintOk", "unresolvedHigh", "checkRefs", "checkSkills", "uiTestsPass")
RULE_ACTION_KEYS = ("G1o", "G2o", "G4", "G5", "G6", "G7", "G8", "G10")
RULE_ACTION_VALUES = ("deny", "ask", "off")
RUN_STATUS = ("running", "blocked", "partial", "completed", "escalated")
PHASES = ("unknown", "implementation", "test", "review", "deliver")
# Directories that are never valid allowPaths entries by themselves (filesystem roots and C4 system directories).
# Root/home ancestors (the rest of C1) depend on the session and are dropped by the gate adapter.
_SYSTEM_DIRS_POSIX = ("/etc", "/usr", "/bin", "/sbin", "/boot", "/var", "/lib", "/lib64", "/System", "/Library",
                      "/private/etc", "/private/var")
_SYSTEM_DIRS_NT = ("c:\\windows", "c:\\program files", "c:\\program files (x86)", "c:\\programdata")

DEFAULTS = {
    "breaker": {
        "mode": "observe",
        "maxRetries": 3,
        "sameErrorThreshold": 3,
        "noProgressCycles": 2,
        "maxConsecutiveBlocks": 5,
        "requiredSignals": ["testsPass"],
        "maxAgents": 50,
    },
    "record": {
        "summaryMaxChars": 200,
        "summaryMode": "masked",
        "eventsMaxBytes": 5242880,
        "keepRuns": 20,
        "keepSessions": 20,
        "maxUnits": 200,
    },
    "store": {"lockTimeoutMs": 3000},
    "signals": {"buildCommands": [], "lintCommands": [], "uiCommands": []},
    "gate": {"maxUnwrapDepth": 2, "allowPaths": [], "ruleActions": {}, "escalateAskModes": []},
    "chain": {"warnDepth": 3},
    "tokens": {"warnAt": None},
    "freeze": {"action": "deny", "strict": False},
    "claims": {"mode": "observe"},
}

# Files under the act directory read by read_act_file, and the freeze.json structure limits (design D-2c-12, D-2c-18).
ACT_FILES = ("freeze.json", "claims.json", "registry.json")
ACT_FILE_LIMIT = 65536
FREEZE_VERSION = 1
FREEZE_MAX_PATHS = 8
FREEZE_MAX_CHARS = 256
# Values a project config may set only when trusted: "ask" relaxes the freeze deny; claims values listed here turn
# conflict observation off. A stricter claims.mode ("ask") is accepted without trust.
_FREEZE_RELAXED = ("ask",)
_CLAIMS_RELAXED = ("off",)
# freeze.strict (act-prd-phase3 D-3-13): true (stricter) is accepted from any config; false relaxes it and is honoured
# only from a trusted config (an untrusted false is dropped and reported as "untrusted.freeze.strict").
_STRICT_RELAXED = (False,)

# Integer keys whose out of range values fall back to the default (not clamped) and are reported (design 2.4(d)).
# This table is the only definition of these ranges; consumers read the loaded value from the config.
_INT_DEFAULT_RANGES = {
    ("chain", "warnDepth"): (1, 10),
}
_MODE_NAME_RE = re.compile(r"^[A-Za-z]{1,32}$")
MAX_ESCALATE_MODES = 8

# Integer keys: (minimum, maximum). Out of range values are clamped and reported.
_INT_RANGES = {
    ("breaker", "maxRetries"): (1, 7),
    ("breaker", "sameErrorThreshold"): (2, 7),
    ("breaker", "noProgressCycles"): (1, 5),
    ("breaker", "maxConsecutiveBlocks"): (1, 7),
    ("breaker", "maxAgents"): (1, 200),
    ("record", "summaryMaxChars"): (40, 200),
    ("record", "eventsMaxBytes"): (1024, 52428800),
    ("record", "keepRuns"): (1, 200),
    ("record", "keepSessions"): (1, 200),
    ("record", "maxUnits"): (10, 500),
    ("store", "lockTimeoutMs"): (100, 6000),
    ("gate", "maxUnwrapDepth"): (1, 3),
}
_ENUMS = {
    ("breaker", "mode"): MODES,
    ("record", "summaryMode"): ("masked", "verb"),
    ("freeze", "action"): ("deny", "ask"),
    ("claims", "mode"): ("observe", "ask"),
}
# Boolean keys: a value that is not a bool keeps the default and is reported.
_BOOLS = (("freeze", "strict"),)

TEMPLATES = {
    "T_SESSION_RESUME": "[runguard] resume run {id12} status={status} phase={phase} retries={n}/{max}",
    "T_SESSION_ERRORS": "[runguard] hook errors since last session: {n}. See {dir}/hook-errors.log",
    "T_SESSION_FOREIGN": ("[runguard] {dir}/ exists but is not owned by runguard; recording disabled. "
                          "Set RUNGUARD_DIR to use another directory."),
    "T_SESSION_VERSION": "[runguard] unsupported state schemaVersion {n}; recording disabled.",
    "T_SESSION_GITIGNORE": "[runguard] add {dir}/ to .gitignore to keep run records out of commits.",
    "T_SESSION_BLOCKMODE": "[runguard] breaker block mode is on; do not combine with other blocking Stop hooks.",
    "T_SESSION_GATE_MISSING": "[runguard] gate script missing; shell safety gate is not active.",
    "T_SESSION_UNTRUSTED": ("[runguard] project config not trusted; {n} gate/signals/freeze/claims settings ignored. "
                            "See the runguard README (project config trust)."),
    "T_SESSION_MIGRATED": ("[runguard] session state upgraded to schemaVersion 2; "
                           "runguard 0.1.x hooks will stop recording this session."),
    "T_SESSION_WOULDBLOCK": ("[runguard] breaker observe mode: would_block={n} in this run; "
                             "block mode stays opt-in (see README)."),
    "T_BREAKER_BLOCK": ("[runguard] run {id12} unmet: {ids}. retry {n}/{max}. "
                        "Re-run the failing checks and fix them; stop if nothing changes."),
    "G0": "gate internal error; set RUNGUARD_GATE=off and restart to bypass",
    "G1": "recursive delete of a critical path",
    "G1o": "recursive delete outside project",
    "G2": "PowerShell/cmd recursive delete of a critical path",
    "G2o": "PowerShell/cmd recursive delete outside project",
    "G3": "disk or system destructive command",
    "G4": "force or delete push",
    "G5": "discarding local git changes",
    "G6": "destructive SQL",
    "G7": "piping downloaded content to a shell",
    "G8": "command cannot be analyzed statically",
    "G10": "updating visual snapshot baselines (playwright test -u/--update-snapshots)",
    "G1p": "recursive delete of a protected runguard or worktree directory",
    "G9": "edit blocked by freeze (outside the frozen paths or inside the runguard directory)",
    "G9s": "shell write or delete while freeze is active (outside the frozen paths or inside the runguard directory)",
    "CL": "file was edited by another agent or session within the last 120 seconds",
    "T_SESSION_FREEZE": ("[runguard] freeze active: {n} path(s); edits outside are denied; shell writes ask "
                         "(non-interactive runs: set gate.escalateAskModes)."),
    # The act directory name for the runguard commands, which cannot read RUNGUARD_DIR themselves (only when it is
    # not the default), and the warning for a RUNGUARD_DIR the hooks ignored.
    "T_SESSION_ACTDIR": "[runguard] act directory: {dir}/ (RUNGUARD_DIR); /runguard commands use this directory.",
    "T_SESSION_DIR_INVALID": ("[runguard] RUNGUARD_DIR is not a valid relative name (letters, digits, . _ -, "
                              "up to 3 parts separated by /); the hooks use .act/ instead."),
    # Expected plugin registry diff (act-prd-phase3 D-3-02); names only, never paths.
    "T_SESSION_REGISTRY_ITEM": "[runguard] registry {verdict} plugin:{ident}",
    "T_SESSION_REGISTRY_VERSION": "[runguard] registry version plugin:{ident} expected={ver} installed={ver2}",
    "T_SESSION_REGISTRY_MORE": "[runguard] registry +{n} more",
}

_SLOT_RE = re.compile(r"\{([A-Za-z0-9_]+)\}")
_ID12_RE = re.compile(r"^[0-9a-f]{12}$")
_DIRSLOT_RE = re.compile(r"^[A-Za-z0-9._/-]{1,64}$")
REGISTRY_VERDICTS = ("missing", "extra")
_IDENT_RE = re.compile(r"[A-Za-z0-9_.-]{1,64}(@[A-Za-z0-9_.-]{1,64})?")
_VER_RE = re.compile(r"[0-9A-Za-z.+-]{1,32}")


# ---------------------------------------------------------------- small helpers

def _env_get(env, name):
    """Non-empty string value of env[name], or None. Never raises."""
    try:
        v = env.get(name) if env is not None else None
    except Exception:
        return None
    return v if isinstance(v, str) and v != "" else None


def _deep_copy(obj):
    if isinstance(obj, dict):
        return {k: _deep_copy(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_deep_copy(v) for v in obj]
    return obj


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _is_link(st):
    """Symbolic link, or a Windows symlink/junction reparse point (cloud placeholders are not links)."""
    return stat.S_ISLNK(st.st_mode) or getattr(st, "st_reparse_tag", 0) in (0xA000000C, 0xA0000003)


def _norm(p):
    return os.path.normcase(os.path.normpath(p))


def _is_under(child, parent):
    """True when child is parent itself or below it (both already real paths)."""
    c, p = _norm(child), _norm(parent)
    if c == p:
        return True
    if not p.endswith(os.sep):
        p += os.sep
    return c.startswith(p)


# ---------------------------------------------------------------- switches, root, home

def _switch_on(env, name):
    """False only when env[name] is "off" (any case, surrounding blanks ignored)."""
    return (_env_get(env, name) or "").strip().lower() != "off"


def switches(env):
    """{"all": bool, "gate": bool, "breaker": "off"|"observe"|"block"|None, "chain": bool, "compact": bool,
    "freeze": bool, "claims": bool, "gatecwd": bool, "registry": bool, "stopfail": bool}.

    RUNGUARD=off disables everything (every bool False, breaker "off"). RUNGUARD_GATE=off disables only the gate,
    RUNGUARD_CHAIN=off only the agent chain/cache features, RUNGUARD_COMPACT=off only the PreCompact stdout,
    RUNGUARD_FREEZE=off only freeze (edit hook and gate G9s), RUNGUARD_CLAIMS=off only edit claims,
    RUNGUARD_GATE_CWD=off only the gate's use of the hook cwd, RUNGUARD_REGISTRY=off only the SessionStart expected
    plugin registry diff and RUNGUARD_STOPFAIL=off only StopFailure recording (only the value "off" has a meaning).
    RUNGUARD_BREAKER is "off"|"observe"|"block"; any other or missing value is None (config decides).
    """
    try:
        if (_env_get(env, "RUNGUARD") or "").strip().lower() == "off":
            return {"all": False, "gate": False, "breaker": "off", "chain": False, "compact": False,
                    "freeze": False, "claims": False, "gatecwd": False, "registry": False, "stopfail": False}
        b = (_env_get(env, "RUNGUARD_BREAKER") or "").strip().lower()
        return {"all": True, "gate": _switch_on(env, "RUNGUARD_GATE"), "breaker": b if b in MODES else None,
                "chain": _switch_on(env, "RUNGUARD_CHAIN"), "compact": _switch_on(env, "RUNGUARD_COMPACT"),
                "freeze": _switch_on(env, "RUNGUARD_FREEZE"), "claims": _switch_on(env, "RUNGUARD_CLAIMS"),
                "gatecwd": _switch_on(env, "RUNGUARD_GATE_CWD"), "registry": _switch_on(env, "RUNGUARD_REGISTRY"),
                "stopfail": _switch_on(env, "RUNGUARD_STOPFAIL")}
    except Exception:
        return {"all": True, "gate": True, "breaker": None, "chain": True, "compact": True,
                "freeze": True, "claims": True, "gatecwd": True, "registry": True, "stopfail": True}


def project_root(hook_input, env, cwd):
    """CLAUDE_PROJECT_DIR, then the hook input cwd, then the cwd argument (the entry point's working directory)."""
    try:
        for cand in (_env_get(env, "CLAUDE_PROJECT_DIR"), get_typed(hook_input, "cwd", str)):
            if isinstance(cand, str) and cand and os.path.isdir(cand):
                return cand
    except Exception:
        pass
    return cwd if isinstance(cwd, str) else ""


def home_dir(env):
    """HOME, then USERPROFILE, then HOMEDRIVE+HOMEPATH from the env argument; "" when none is set."""
    try:
        for name in ("HOME", "USERPROFILE"):
            v = _env_get(env, name)
            if v:
                return v
        drive, path = _env_get(env, "HOMEDRIVE"), _env_get(env, "HOMEPATH")
        if drive and path:
            return drive + path
    except Exception:
        pass
    return ""


def effective_mode(event, requested, caps):
    """Breaker mode after capability demotion (design 2.13).

    off stays off. block needs caps BLOCK_MODE_SHIPPABLE True, and for SubagentStop also SUBAGENT_BLOCK_SUPPORTED
    True; otherwise it becomes observe. Unknown requested values are treated as observe.
    """
    try:
        if requested == "off":
            return "off"
        if requested != "block":
            return "observe"
        if not isinstance(caps, dict) or caps.get("BLOCK_MODE_SHIPPABLE") is not True:
            return "observe"
        if event == "SubagentStop" and caps.get("SUBAGENT_BLOCK_SUPPORTED") is not True:
            return "observe"
        return "block"
    except Exception:
        return "observe"


# ---------------------------------------------------------------- act directory

def resolve_act_dir(root, env):
    """(path | None, warning code | None) for <root>/<RUNGUARD_DIR or .act> (design 2.4.1)."""
    try:
        if not isinstance(root, str) or not root:
            return (None, None)
        warn = None
        name = _env_get(env, "RUNGUARD_DIR")
        if name is None:
            name = ACT_DEFAULT
        elif not _DIR_RE.match(name) or any(seg in (".", "..") for seg in name.split("/")):
            name, warn = ACT_DEFAULT, W_DIR_INVALID
        path = os.path.join(root, *name.split("/"))
        if not _is_under(os.path.realpath(path), os.path.realpath(root)) or \
                _norm(os.path.realpath(path)) == _norm(os.path.realpath(root)):
            return (None, W_DIR_ESCAPE)
        return (path, warn)
    except Exception:
        return (None, W_DIR_ESCAPE)


def _read_regular(path, limit=MAX_READ):
    """(status, bytes). status: "missing" | "bad" (not a regular file, link, too large or unreadable) | "ok"."""
    try:
        st = os.lstat(path)
    except (FileNotFoundError, NotADirectoryError):
        return ("missing", b"")
    except (OSError, ValueError):
        return ("bad", b"")
    if _is_link(st) or not stat.S_ISREG(st.st_mode) or st.st_size > limit:
        return ("bad", b"")
    try:
        with open(path, "rb") as f:
            return ("ok", f.read(limit + 1)[:limit])
    except (OSError, ValueError):
        return ("bad", b"")


def read_act_file(act, name, limit=ACT_FILE_LIMIT):
    """Bytes of <act>/<name> for name in ACT_FILES (freeze.json, claims.json, registry.json), or None.

    None when the act directory is missing, a link or not a directory, when the file is missing, a link, not a regular
    file or larger than limit (1 to ACT_FILE_LIMIT bytes), or on any error. Never raises."""
    try:
        if not isinstance(act, str) or not act or "\x00" in act or not isinstance(name, str) or name not in ACT_FILES:
            return None
        if not _is_int(limit) or limit < 1 or limit > ACT_FILE_LIMIT:
            return None
        st = os.lstat(act)
        if _is_link(st) or not stat.S_ISDIR(st.st_mode):
            return None
        path = os.path.join(act, name)
        st = os.lstat(path)
        if _is_link(st) or not stat.S_ISREG(st.st_mode) or st.st_size > limit:
            return None
        with open(path, "rb") as f:
            data = f.read(limit + 1)
        return data if len(data) <= limit else None
    except Exception:
        return None


def read_freeze(act):
    """{"raw": [path strings], "act": act} for a structurally valid <act>/freeze.json, otherwise None. Never raises.

    Structure only (design D-2c-18): a JSON object with "v" == 1 (an integer, not a bool) and "paths", a list of
    1 to FREEZE_MAX_PATHS strings of 1 to FREEZE_MAX_CHARS characters without NUL. Path meaning (separators, absolute
    paths, "..") is checked by the callers (rg_scope.freeze_paths and its gate copy). The edit hook and the gate both
    use this loader.
    """
    try:
        if not isinstance(act, str) or not act:
            return None
        raw = read_act_file(act, "freeze.json")
        if raw is None:
            return None
        doc = json.loads(raw.decode("utf-8-sig"))
        if not isinstance(doc, dict):
            return None
        v = doc.get("v")
        if not _is_int(v) or v != FREEZE_VERSION:
            return None
        paths = doc.get("paths")
        if not isinstance(paths, list) or not 1 <= len(paths) <= FREEZE_MAX_PATHS:
            return None
        for p in paths:
            if not isinstance(p, str) or not 1 <= len(p) <= FREEZE_MAX_CHARS or "\x00" in p:
                return None
        return {"raw": list(paths), "act": act}
    except Exception:
        return None


def act_state(act_path):
    """"absent" | "foreign" | "unknown_version" | "owned", judged from the marker (design 2.4.1)."""
    try:
        if not isinstance(act_path, str) or not act_path:
            return "absent"
        try:
            st = os.lstat(act_path)
        except FileNotFoundError:
            return "absent"
        except (OSError, ValueError):
            return "foreign"
        if _is_link(st) or not stat.S_ISDIR(st.st_mode):
            return "foreign"
        status, raw = _read_regular(os.path.join(act_path, MARKER), 65536)
        if status != "ok":
            return "foreign"
        try:
            marker = json.loads(raw.decode("utf-8-sig"))
        except (ValueError, UnicodeDecodeError):
            return "foreign"
        if not isinstance(marker, dict) or marker.get("owner") != "runguard":
            return "foreign"
        ver = marker.get("schemaVersion")
        if not _is_int(ver) or ver < 0 or ver > MARKER_VERSION:
            return "unknown_version"
        return "owned"
    except Exception:
        return "foreign"


# ---------------------------------------------------------------- config

def _warn_key(*parts):
    """Warning key path; parts that are not plain identifiers are cut off (log line format, design 2.4.2)."""
    out = []
    for p in parts:
        if not isinstance(p, str) or not _KEY_RE.match(p):
            break
        out.append(p)
    return ".".join(out) if out else "config"


def _is_abs_path(p):
    return isinstance(p, str) and 0 < len(p) <= 1024 and (
        p.startswith("/") or re.match(r"^[A-Za-z]:[\\/]", p) is not None or p.startswith("\\\\"))


def _is_root_or_system(p):
    if "\\" in p or re.match(r"^[A-Za-z]:", p):
        n = ntpath.normcase(ntpath.normpath(p)).rstrip("\\")
        if re.match(r"^[a-z]:$", n) or n == "":
            return True
        return n in _SYSTEM_DIRS_NT
    n = posixpath.normpath(p)
    if n in ("/", "//"):
        return True
    return n.rstrip("/") in _SYSTEM_DIRS_POSIX


def _load_commands(val, section, key, warns):
    if not isinstance(val, list):
        warns.append(_warn_key(section, key))
        return []
    out = []
    for i, item in enumerate(val):
        if len(out) >= 10:
            warns.append(_warn_key(section, key))
            break
        if not isinstance(item, str) or not item or len(item) > 200:
            warns.append(_warn_key(section, key, str(i)))
            continue
        try:
            re.compile(item)
        except (re.error, ValueError, RecursionError, OverflowError):
            warns.append(_warn_key(section, key, str(i)))
            continue
        out.append(item)
    return out


def _apply_section(cfg, section, user, warns):
    if not isinstance(user, dict):
        warns.append(_warn_key(section))
        return
    for key, val in user.items():
        if not isinstance(key, str) or key not in DEFAULTS[section]:
            warns.append(_warn_key(section, key))
            continue
        rng = _INT_RANGES.get((section, key))
        enum = _ENUMS.get((section, key))
        drng = _INT_DEFAULT_RANGES.get((section, key))
        if drng is not None:
            if _is_int(val) and drng[0] <= val <= drng[1]:
                cfg[section][key] = val
            else:
                warns.append(_warn_key(section, key))  # keeps the default
        elif (section, key) == ("tokens", "warnAt"):
            if val is None or (_is_int(val) and val >= 1):
                cfg[section][key] = val
            else:
                cfg[section][key] = None
                warns.append(_warn_key(section, key))
        elif rng is not None:
            if not _is_int(val):
                warns.append(_warn_key(section, key))
                continue
            lo, hi = rng
            if val < lo or val > hi:
                warns.append(_warn_key(section, key))
                val = lo if val < lo else hi
            cfg[section][key] = val
        elif enum is not None:
            if val in enum and isinstance(val, str):
                cfg[section][key] = val
            else:
                warns.append(_warn_key(section, key))
        elif (section, key) in _BOOLS:
            if isinstance(val, bool):
                cfg[section][key] = val
            else:
                warns.append(_warn_key(section, key))  # keeps the default
        elif (section, key) == ("breaker", "requiredSignals"):
            if not isinstance(val, list):
                warns.append(_warn_key(section, key))
                continue
            sig = []
            for s in val:
                if isinstance(s, str) and s in SIGNAL_IDS and s not in sig:
                    sig.append(s)
                else:
                    warns.append(_warn_key(section, key))
            if 1 <= len(sig) <= len(SIGNAL_IDS):
                cfg[section][key] = sig
            elif _warn_key(section, key) not in warns:
                warns.append(_warn_key(section, key))
        elif section == "signals":
            cfg[section][key] = _load_commands(val, section, key, warns)
        elif (section, key) == ("gate", "allowPaths"):
            if not isinstance(val, list):
                warns.append(_warn_key(section, key))
                continue
            paths = []
            for i, p in enumerate(val):
                if len(paths) >= 20:
                    warns.append(_warn_key(section, key))
                    break
                if not _is_abs_path(p) or _is_root_or_system(p):
                    warns.append(_warn_key(section, key, str(i)))
                    continue
                paths.append(p)
            cfg[section][key] = paths
        elif (section, key) == ("gate", "ruleActions"):
            if not isinstance(val, dict):
                warns.append(_warn_key(section, key))
                continue
            acts = {}
            for rk, rv in val.items():
                if rk == "G8" and rv == "off":
                    warns.append(_warn_key(section, key, rk))  # G8 can be deny or ask, never off
                elif rk in RULE_ACTION_KEYS and isinstance(rv, str) and rv in RULE_ACTION_VALUES:
                    acts[rk] = rv
                else:
                    warns.append(_warn_key(section, key, rk))
            cfg[section][key] = acts
        elif (section, key) == ("gate", "escalateAskModes"):
            if not isinstance(val, list):
                warns.append(_warn_key(section, key))
                continue
            modes = []
            for i, m in enumerate(val):
                if len(modes) >= MAX_ESCALATE_MODES:
                    warns.append(_warn_key(section, key))
                    break
                if not isinstance(m, str) or not _MODE_NAME_RE.fullmatch(m):
                    warns.append(_warn_key(section, key, str(i)))
                    continue
                if m not in modes:
                    modes.append(m)
            cfg[section][key] = modes
        else:
            warns.append(_warn_key(section, key))


def _trusted_shas(env, home):
    """sha256 hex values the user trusts: ENV_TRUSTED (comma or space separated) and the user-level trust file."""
    out = set()
    try:
        v = _env_get(env, ENV_TRUSTED)
        if v:
            for t in re.split(r"[\s,;]+", v.strip().lower()):
                if _SHA256_RE.match(t):
                    out.add(t)
        if isinstance(home, str) and home:
            status, raw = _read_regular(os.path.join(home, *TRUST_FILE), 65536)
            if status == "ok":
                for ln in raw.decode("utf-8-sig", "replace").splitlines():
                    t = ln.split("#", 1)[0].strip().lower()
                    if _SHA256_RE.match(t):
                        out.add(t)
    except Exception:
        pass
    return out


def config_trusted(raw, env, home):
    """True when the user (never the project) has trusted this exact config content.

    Sources, all outside the project tree: ENV_TRUST_ALL == "1" (trust any project config in this session),
    ENV_TRUSTED listing the config's sha256, or <home>/.config/act/runguard-trusted.txt listing it (one per line).
    """
    try:
        if _env_get(env, ENV_TRUST_ALL) == "1":
            return True
        if not isinstance(raw, (bytes, bytearray)):
            return False
        return hashlib.sha256(bytes(raw)).hexdigest() in _trusted_shas(env, home)
    except Exception:
        return False


def _restrict_untrusted(cfg, warns, user=None):
    """Drop the settings an untrusted project config must not control; report each as "untrusted.<key>".

    user is the parsed config document; it tells an explicit relaxing value (freeze.strict false) from the default.
    """
    gate = cfg.get("gate") or {}
    acts = gate.get("ruleActions") or {}
    for rk in [k for k, v in acts.items() if v == "off"]:
        del acts[rk]
        warns.append("untrusted." + _warn_key("gate", "ruleActions", rk))
    if gate.get("allowPaths"):
        gate["allowPaths"] = []
        warns.append("untrusted.gate.allowPaths")
    if gate.get("escalateAskModes"):
        gate["escalateAskModes"] = []
        warns.append("untrusted.gate.escalateAskModes")
    sig = cfg.get("signals") or {}
    for key in ("buildCommands", "lintCommands", "uiCommands"):
        if sig.get(key):
            sig[key] = []
            warns.append("untrusted." + _warn_key("signals", key))
    freeze = cfg.get("freeze") or {}
    if freeze.get("action") in _FREEZE_RELAXED:
        freeze["action"] = DEFAULTS["freeze"]["action"]
        warns.append("untrusted.freeze.action")
    ufreeze = user.get("freeze") if isinstance(user, dict) else None
    if isinstance(ufreeze, dict) and "strict" in ufreeze and isinstance(ufreeze["strict"], bool) and \
            ufreeze["strict"] in _STRICT_RELAXED:
        freeze["strict"] = DEFAULTS["freeze"]["strict"]
        warns.append("untrusted.freeze.strict")
    claims = cfg.get("claims") or {}
    if claims.get("mode") in _CLAIMS_RELAXED:
        claims["mode"] = DEFAULTS["claims"]["mode"]
        warns.append("untrusted.claims.mode")


def load_config(act_path, env=None, home=None):
    """(config, warning key paths, config sha1[:8] or "00000000").

    config = DEFAULTS deep copy overlaid with valid user values (integers clamped). A missing config gives no
    warnings; an unreadable, non-regular or broken config gives DEFAULTS and the warning "config".

    env/home (hook entry points pass them): enable the trust boundary. Unless config_trusted(raw, env, home), the
    project config cannot turn gate rules off, add allowPaths, set escalateAskModes, wire signals.* commands, relax
    freeze.action to "ask", set freeze.strict to false or turn claims.mode off; those values are dropped and reported as "untrusted.<key>" warnings. Without env (pure parsing, tests) every valid value is applied.
    """
    cfg = _deep_copy(DEFAULTS)
    warns = []
    sha = SHA_NONE
    try:
        if not isinstance(act_path, str) or not act_path:
            return (cfg, warns, sha)
        status, raw = _read_regular(os.path.join(act_path, CONFIG))
        if status == "missing":
            return (cfg, warns, sha)
        if status != "ok":
            return (cfg, ["config"], sha)
        sha = hashlib.sha1(raw).hexdigest()[:8]
        try:
            user = json.loads(raw.decode("utf-8-sig"))
        except (ValueError, UnicodeDecodeError, RecursionError):
            return (cfg, ["config"], sha)
        if not isinstance(user, dict):
            return (cfg, ["config"], sha)
        for section, val in user.items():
            if not isinstance(section, str) or section not in DEFAULTS:
                warns.append(_warn_key(section))
                continue
            _apply_section(cfg, section, val, warns)
        if env is not None and not config_trusted(raw, env, home):
            _restrict_untrusted(cfg, warns, user)
        dedup = []
        for w in warns:
            if w not in dedup:
                dedup.append(w)
        return (cfg, dedup, sha)
    except Exception:
        return (_deep_copy(DEFAULTS), ["config"], sha)


# ---------------------------------------------------------------- input, rendering

def valid_path_str(v, limit=4096):
    """v when it is a non-empty str of at most limit characters without NUL, else None (canonical path rule;
    rg_gate keeps its own copy because it may import only rg_shparse)."""
    if not isinstance(v, str) or not v or len(v) > limit or "\x00" in v:
        return None
    return v


def get_typed(d, key, typ):
    """d[key] when d is a dict and the value has type typ (bool is not accepted as int unless bool is listed)."""
    try:
        if not isinstance(d, dict) or key not in d:
            return None
        v = d[key]
        types = typ if isinstance(typ, tuple) else (typ,)
        if isinstance(v, bool) and bool not in types:
            return None
        return v if isinstance(v, types) else None
    except Exception:
        return None


def _slot_value(name, v):
    if name == "id12":
        return v if isinstance(v, str) and _ID12_RE.match(v) else "?"
    if name == "status":
        return v if isinstance(v, str) and v in RUN_STATUS else "?"
    if name == "phase":
        return v if isinstance(v, str) and v in PHASES else "?"
    if name in ("n", "max"):
        return str(v) if _is_int(v) and 0 <= v <= 99999 else "?"
    if name == "dir":
        return v if isinstance(v, str) and _DIRSLOT_RE.match(v) else "?"
    if name == "verdict":
        return v if isinstance(v, str) and v in REGISTRY_VERDICTS else "?"
    if name == "ident":
        return v if isinstance(v, str) and _IDENT_RE.fullmatch(v) else "?"
    if name in ("ver", "ver2"):
        return v if isinstance(v, str) and _VER_RE.fullmatch(v) else "?"
    if name == "ids":
        if isinstance(v, str):
            v = v.split(",")
        if isinstance(v, (list, tuple)) and v and all(isinstance(x, str) and x in SIGNAL_IDS for x in v):
            return ",".join(v)
        return "?"
    return "?"


def render(template_id, slots):
    """Fixed template with validated slots; a slot that fails validation (or is missing) becomes "?"."""
    try:
        tpl = TEMPLATES.get(template_id) if isinstance(template_id, str) else None
        if tpl is None:
            return ""
        s = slots if isinstance(slots, dict) else {}
        return _SLOT_RE.sub(lambda m: _slot_value(m.group(1), s.get(m.group(1))), tpl)
    except Exception:
        return ""


def parse_stdin(raw):
    """Hook stdin as a dict, or None when it is not a UTF-8 JSON object."""
    try:
        if isinstance(raw, (bytes, bytearray)):
            raw = bytes(raw).decode("utf-8-sig")
        if not isinstance(raw, str):
            return None
        d = json.loads(raw)
        return d if isinstance(d, dict) else None
    except Exception:
        return None
