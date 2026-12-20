#!/usr/bin/env python
"""Hook test helper (act-prd-phase2b design 2.2, 2.4(c), D-2b-07, D-2b-12, TASK-02): state v2 migration and commit probes.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); imports only stdlib, the runguard hook modules (rg_*) at call time through
importlib, scripts/hooktest_ext.py (the schema mini validator) and the frozen runguard 0.2.0 copy under
scripts/hook_tests/data/compat_0_2_0 (loaded from its file path, or run in a child process).

  project_v1(state, schema=None)
                    state with every key the frozen v1 schema (state.v1.schema.json) does not define removed,
                    recursively (objects with "properties", arrays with "items"; maps without "properties" are kept
                    whole), and schemaVersion set to the v1 const. This is the D-2b-07 projection. Values outside
                    a v1 enum are converted (2b review #12): escalation.reason "cycle" -> "noProgress", array items
                    such as requiredSignals "uiTestsPass" are dropped.
  schema_errors(path, schema=None)
                    {"errors": [...]} for the JSON at path against state.schema.json (or the given schema).
  v1_projection_check(path, overrides=None)
                    {"v2Ok", "v1Ok", "errors", "reason", "requiredSignals"}: the state at path (dotted-key overrides
                    applied first) passes state.schema.json, and project_v1 of it passes state.v1.schema.json.
  registry_tripwire()
                    {"count", "files"}: registry/capability schema files other than registry.v1.schema.json under
                    docs/prd-ecosystem/schemas and plugins/*/schemas (act-prd-phase3 D-3-06; expected 0).
  compat_source(name)
                    {"bad", "files", "version"}: scripts/hook_tests/data/<name>/README.md sha1 lines against the
                    copied files (both ways) and the copied plugin.json version.
  consts()          {"stateSchemaVersion", "schemaConst", "v1SchemaConst", "markerVersion", "coreHasSchemaVersion",
                     "writer"}: rg_runs.SCHEMA_VERSION, the state.schema.json and state.v1.schema.json schemaVersion
                    consts, rg_core.MARKER_VERSION, hasattr(rg_core, "SCHEMA_VERSION") and rg_runs.WRITER.
  file_sha1(path)   {"sha1": hex} of the file bytes.
  text_count(path, needle)
                    {"count": n} occurrences of needle in the whole file (fenced code included).
  migrate_check(path, mutate=None)
                    {"schemaOk", "projectEq", "idempotent", "inputIntact", "errors"} for rg_runs.migrate(<JSON at
                    path>): the result passes state.schema.json; project_v1(result) equals what runguard 0.2.0's
                    migrate returns for the same input (for a v1 input that is the input itself); migrate(result) ==
                    result; the input is unchanged. mutate="rename" renames one v1 key of the result first (the
                    sensitivity probe: projectEq must turn false).
  v2_copy(path, overrides=None)
                    {"equal", "detached", "inputIntact"} for a v2 input (top-level overrides applied first, e.g.
                    {"schemaVersion": 2, "xFuture": 1}): migrate returns an equal copy that shares no container
                    with the input, and the input is unchanged.
  commit_probe(root, scenario)
                    Calls rg_store.commit in <root>/.act (the case sets up an owned act directory, session "s1").
                    "migrated": v1 sample state, two commits -> {"migratedFrom": [1, None], "schemaVersion": 2}
                    "extrakey": one commit whose mutate queues three (action, summary) pairs in extra, then one
                                plain commit -> {"seq", "extraSeq", "lastSeq", "nextSeq", "actions", "copies"}
                    "extracap": six pairs -> {"extraLines", "cap", "lastSeq", "overflowLines"}
                    "noextra":  extra=None and extra=[] against runguard 0.2.0's commit on the same input ->
                                {"eventsSameNone", "eventsSameEmpty", "resultSame", "stateDiff"} (stateDiff = the
                                dotted paths whose values differ from the 0.2.0 state)
                    "writer":   one commit -> {"writer", "writerOk", "pattern"}
                    Every scenario also returns "schemaOk" for the final state.
  cycle_neutral(root)
                    Same Stop input on two states that differ only in escalation (null vs reason "cycle"):
                    {"sameHook": bool, "sameDecide": bool, "hook": {...}, "decide": {...}}. sameHook compares the
                    breaker.py stop exit code, stdout and recorded event action/summary and the saved
                    circuitBreaker/run.status; sameDecide compares rg_breaker.decide in observe and in block
                    (BLOCK_MODE_SHIPPABLE true) mode, ignoring the escalation key itself.
Relative file paths resolve against the repository root.
"""
import copy
import glob
import hashlib
import importlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(REPO, "scripts")
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
STATE_SCHEMA = os.path.join(REPO, "docs", "prd-ecosystem", "schemas", "state.schema.json")
STATE_V1_SCHEMA = os.path.join(REPO, "docs", "prd-ecosystem", "schemas", "state.v1.schema.json")
SAMPLE_V1 = os.path.join(SCRIPTS, "hook_tests", "data", "state_v1_sample.json")
COMPAT_020_HOOKS = os.path.join(SCRIPTS, "hook_tests", "data", "compat_0_2_0", "plugins", "runguard", "hooks")
SESSION = "s1"
NOW = "2026-12-01T10:00:00Z"
CTX = {"event": "PostToolUse", "source": None, "session_id": SESSION, "pid": 1, "hook": "record"}
PROC_TIMEOUT = 30

# Commit driver for runguard 0.2.0 (child process, so its rg_store/rg_runs/rg_log never mix with the current ones).
_COMMIT_020 = r'''
import json, sys
spec = json.loads(sys.stdin.buffer.read().decode("utf-8"))
sys.path.insert(0, spec["hooks"])
import rg_store
res = rg_store.commit(spec["act"], {}, spec["ctx"], spec["event"], None, spec["now"])
sys.stdout.write(json.dumps(res))
'''


def _import(name):
    for p in (SCRIPTS, HOOKS_DIR):
        if p not in sys.path:
            sys.path.append(p)
    return importlib.import_module(name)


def _path(p):
    return p if os.path.isabs(p) else os.path.join(REPO, p)


def _load(path):
    with open(_path(path), encoding="utf-8") as f:
        return json.load(f)


def _schema_errors(inst, schema_path=STATE_SCHEMA):
    ext = _import("hooktest_ext")
    schema = _load(schema_path)
    problems = ext.schema_problems(schema)
    if problems:
        return ["schema: " + p for p in problems[:3]]
    return ext.validate(inst, schema)


def _json_eq(a, b):
    return _import("hooktest_ext").json_equal(a, b)


def _rg_runs_020():
    """runguard 0.2.0 rg_runs loaded from the frozen copy under its own module name (it imports no rg_* module)."""
    spec = importlib.util.spec_from_file_location("rg_runs_020", os.path.join(COMPAT_020_HOOKS, "rg_runs.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# ---------------------------------------------------------------- projection and constants

# v2 enum values the frozen v1 schema does not know, mapped to the v1 value a v1 reader acts on the same way
# (2b review #12). "cycle" (D-2b-10 chain cycle) is a run that stopped making progress.
_V1_VALUE_MAP = {("escalation", "reason"): {"cycle": "noProgress"}}


def _in_enum(v, node):
    return not (isinstance(node, dict) and isinstance(node.get("enum"), list)) or any(
        _json_eq(v, e) for e in node["enum"])


def project_v1(state, schema=None):
    """D-2b-07 projection: keys the frozen v1 schema does not define are removed recursively, and values outside a
    v1 enum are converted (2b review #12): an object value is mapped through _V1_VALUE_MAP, an array item is
    dropped. A value with no mapping is kept, so the v1 check still reports it."""
    doc = schema if isinstance(schema, dict) else _load(schema or STATE_V1_SCHEMA)

    def walk(v, node, path=()):
        if isinstance(v, dict) and isinstance(node, dict) and isinstance(node.get("properties"), dict):
            props = node["properties"]
            out = {}
            for k, x in v.items():
                if k not in props:
                    continue
                y = walk(x, props[k], path + (k,))
                if not _in_enum(y, props[k]):
                    y = _V1_VALUE_MAP.get(path + (k,), {}).get(y, y) if isinstance(y, str) else y
                out[k] = y
            return out
        if isinstance(v, list) and isinstance(node, dict) and isinstance(node.get("items"), dict):
            item = node["items"]
            return [walk(x, item, path) for x in v if _in_enum(x, item)]
        return copy.deepcopy(v)

    out = walk(state, doc)
    const = ((doc.get("properties") or {}).get("schemaVersion") or {}).get("const")
    if isinstance(out, dict) and "schemaVersion" in out and const is not None:
        out["schemaVersion"] = const
    return out


def consts():
    rg_runs, rg_core = _import("rg_runs"), _import("rg_core")
    ver = lambda p: ((_load(p).get("properties") or {}).get("schemaVersion") or {}).get("const")
    return {"stateSchemaVersion": getattr(rg_runs, "SCHEMA_VERSION", None), "schemaConst": ver(STATE_SCHEMA),
            "v1SchemaConst": ver(STATE_V1_SCHEMA), "markerVersion": getattr(rg_core, "MARKER_VERSION", None),
            "coreHasSchemaVersion": hasattr(rg_core, "SCHEMA_VERSION"), "writer": getattr(rg_runs, "WRITER", None)}


def text_count(path, needle):
    """Occurrences of needle in the whole file text (fenced code included, unlike the grep kind)."""
    with open(_path(path), encoding="utf-8") as f:
        return {"count": f.read().count(needle)}


def file_sha1(path):
    with open(_path(path), "rb") as f:
        return {"sha1": hashlib.sha1(f.read()).hexdigest()}


def schema_errors(path, schema=None):
    """{"errors": [...]} for the JSON at path against state.schema.json (or the schema file given)."""
    return {"errors": _schema_errors(_load(path), schema or STATE_SCHEMA)}


def _set_dotted(doc, dotted, value):
    keys = dotted.split(".")
    cur = doc
    for k in keys[:-1]:
        cur = cur.setdefault(k, {})
    cur[keys[-1]] = value


def v1_projection_check(path, overrides=None):
    """project_v1 of a v2 state (dotted-key overrides applied first) against the frozen v1 schema:
    {"v2Ok", "v1Ok", "errors" (v1 errors), "reason" (projected escalation.reason), "requiredSignals" (projected)}."""
    x = _load(path)
    for k, v in (overrides or {}).items():
        _set_dotted(x, k, copy.deepcopy(v))
    p = project_v1(x)
    errs = _schema_errors(p, STATE_V1_SCHEMA)
    esc = p.get("escalation") if isinstance(p.get("escalation"), dict) else {}
    return {"v2Ok": not _schema_errors(x), "v1Ok": not errs, "errors": errs[:3], "reason": esc.get("reason"),
            "requiredSignals": (p.get("circuitBreaker") or {}).get("requiredSignals")}


# Fixed globs of D-3-06: a registry or capability schema other than registry.v1 means the taxonomy schema arrived.
_TRIPWIRE_GLOBS = (("docs", "prd-ecosystem", "schemas", "*.schema.json"), ("plugins", "*", "schemas", "*.schema.json"))


def registry_tripwire():
    """{"count", "files"}: schema files under the D-3-06 globs whose name holds "registry" or "capabilit" and is not
    registry.v1.schema.json. Expected 0. When it turns non-zero, replace this check with the field-name superset
    check (taxonomy AC-012-5, Phase 3 AC-052-4)."""
    found = set()
    for parts in _TRIPWIRE_GLOBS:
        for p in glob.glob(os.path.join(REPO, *parts)):
            name = os.path.basename(p).lower()
            if name != "registry.v1.schema.json" and ("registry" in name or "capabilit" in name):
                found.add(os.path.relpath(p, REPO).replace(os.sep, "/"))
    return {"count": len(found), "files": sorted(found)}


_SHA1_LINE = re.compile(r"^([0-9a-f]{40})  (plugins/\S+)$")


def compat_source(name):
    """{"bad", "files", "version"} for scripts/hook_tests/data/<name>: every "<sha1>  <path>" line of its README.md
    matches the copied file, every copied file under plugins/ is listed, and version is the plugin.json version."""
    base = os.path.join(SCRIPTS, "hook_tests", "data", name)
    listed, bad = {}, []
    with open(os.path.join(base, "README.md"), encoding="utf-8") as f:
        for line in f:
            m = _SHA1_LINE.match(line.rstrip("\n"))
            if m:
                listed[m.group(2)] = m.group(1)
    on_disk = set()
    for d, dirs, files in os.walk(os.path.join(base, "plugins")):
        dirs[:] = [x for x in dirs if x != "__pycache__"]
        for fn in files:
            on_disk.add(os.path.relpath(os.path.join(d, fn), base).replace(os.sep, "/"))
    for rel in sorted(on_disk | set(listed)):
        if rel not in listed or rel not in on_disk:
            bad.append(rel)
            continue
        with open(os.path.join(base, rel), "rb") as f:
            if hashlib.sha1(f.read()).hexdigest() != listed[rel]:
                bad.append(rel)
    try:
        version = _load(os.path.join(base, "plugins", "runguard", ".claude-plugin", "plugin.json")).get("version")
    except (OSError, ValueError):
        version = None
    return {"bad": bad, "files": len(listed), "version": version}


# ---------------------------------------------------------------- migrate

def migrate_check(path, mutate=None):
    x = _load(path)
    before = copy.deepcopy(x)
    out = _import("rg_runs").migrate(x)
    if mutate == "rename":
        out["ownerRenamed"] = out.pop("owner", None)
    elif mutate is not None:
        raise ValueError("mutate must be None or 'rename'")
    errs = _schema_errors(out)
    want = _rg_runs_020().migrate(copy.deepcopy(before))
    again = _import("rg_runs").migrate(copy.deepcopy(out))
    return {"schemaOk": not errs, "projectEq": _json_eq(project_v1(out), want),
            "idempotent": _json_eq(again, out), "inputIntact": _json_eq(x, before), "errors": errs[:3]}


def v2_copy(path, overrides=None):
    x = _load(path)
    x.update(overrides or {})
    before = copy.deepcopy(x)
    out = _import("rg_runs").migrate(x)
    equal = _json_eq(out, x)
    intact = _json_eq(x, before)
    # Detached: changing every container of the result leaves the input as it was.
    def poke(v):
        if isinstance(v, dict):
            for k in list(v):
                poke(v[k])
            v["__poke__"] = 1
        elif isinstance(v, list):
            for e in v:
                poke(e)
            v.append("__poke__")
    poke(out)
    return {"equal": equal, "detached": _json_eq(x, before), "inputIntact": intact}


# ---------------------------------------------------------------- commit

def _event(summary="probe"):
    return {"v": 1, "seq": None, "ts": NOW, "event": "PostToolUse", "tool_name": "Bash", "sessionId": SESSION,
            "agentId": None, "unitId": None, "ok": True, "summary": summary, "sig": None, "kind": "shell",
            "action": None}


def _sdir(act):
    return os.path.join(act, "sessions", _import("rg_runs").session_key(SESSION))


def _state(act):
    with open(os.path.join(_sdir(act), "state.json"), encoding="utf-8") as f:
        return json.load(f)


def _event_lines(act, state):
    p = os.path.join(_sdir(act), state["meta"]["eventsFile"])
    with open(p, "rb") as f:
        return f.read()


def _log_lines(act, kind):
    p = os.path.join(act, "hook-errors.log")
    if not os.path.exists(p):
        return 0
    with open(p, encoding="utf-8") as f:
        return sum(1 for line in f if (" %s" % kind) in line)


def _flat(v, prefix=""):
    if isinstance(v, dict):
        out = {}
        for k, x in v.items():
            out.update(_flat(x, prefix + k + "."))
        return out or {prefix[:-1]: {}}
    return {prefix[:-1]: v}


def _commit_020(act):
    spec = {"hooks": COMPAT_020_HOOKS, "act": act, "ctx": CTX, "event": _event(), "now": NOW}
    p = subprocess.run([sys.executable, "-I", "-c", _COMMIT_020], input=json.dumps(spec).encode("utf-8"),
                       capture_output=True, timeout=PROC_TIMEOUT)
    if p.returncode != 0:
        raise RuntimeError("0.2.0 commit failed: " + p.stderr.decode("utf-8", "replace")[-300:])
    return json.loads(p.stdout.decode("utf-8"))


def _fresh_act(root, name):
    """A copy of the case's owned act directory (only its marker) at <root>/<name>/.act."""
    src = os.path.join(root, ".act")
    dst = os.path.join(root, name, ".act")
    os.makedirs(dst)
    shutil.copyfile(os.path.join(src, "runguard.json"), os.path.join(dst, "runguard.json"))
    return dst


def commit_probe(root, scenario):
    rg_store, rg_runs = _import("rg_store"), _import("rg_runs")
    act = os.path.join(root, ".act")
    out = {}
    if scenario == "migrated":
        os.makedirs(_sdir(act), exist_ok=True)
        shutil.copyfile(SAMPLE_V1, os.path.join(_sdir(act), "state.json"))
        r1 = rg_store.commit(act, {}, CTX, _event(), None, NOW)
        r2 = rg_store.commit(act, {}, CTX, _event(), None, NOW)
        out = {"migratedFrom": [r1.get("migratedFrom"), r2.get("migratedFrom")],
               "schemaVersion": _state(act).get("schemaVersion")}
    elif scenario in ("extrakey", "extracap"):
        n = 3 if scenario == "extrakey" else 6
        extra = []

        def mutate(s, seq):
            for i in range(n):
                extra.append(("cycle" if i % 2 == 0 else "depth_warn", "probe %d" % i))
            return s

        r = rg_store.commit(act, {}, CTX, _event(), mutate, NOW, extra)
        st = _state(act)
        lines = [json.loads(x) for x in _event_lines(act, st).decode("utf-8").splitlines()]
        main, derived = lines[0], lines[1:]
        if scenario == "extrakey":
            nxt = rg_store.commit(act, {}, CTX, _event(), None, NOW)
            keep = lambda e: {k: v for k, v in e.items() if k not in ("seq", "action", "summary")}
            out = {"seq": r.get("seq"), "extraSeq": [e.get("seq") for e in derived],
                   "lastSeq": st["meta"]["lastSeq"], "nextSeq": nxt.get("seq"),
                   "actions": [e.get("action") for e in derived],
                   "copies": all(keep(e) == keep(main) for e in derived)}
        else:
            out = {"extraLines": len(derived), "cap": getattr(rg_store, "EXTRA_MAX_LINES", None),
                   "lastSeq": st["meta"]["lastSeq"], "overflowLines": _log_lines(act, "EmitOverflow")}
    elif scenario == "noextra":
        a_none, a_empty, a_020 = (_fresh_act(root, n) for n in ("none", "empty", "v020"))
        r_none = rg_store.commit(a_none, {}, CTX, _event(), None, NOW)
        r_empty = rg_store.commit(a_empty, {}, CTX, _event(), None, NOW, [])
        r_020 = _commit_020(a_020)
        s_none, s_empty, s_020 = _state(a_none), _state(a_empty), _state(a_020)
        e_020 = _event_lines(a_020, s_020)
        f_none, f_020 = _flat(s_none), _flat(s_020)
        diff = sorted(k for k in set(f_none) | set(f_020) if k not in f_none or k not in f_020
                      or not _json_eq(f_none[k], f_020[k]))
        res = lambda r: {k: v for k, v in r.items() if k != "migratedFrom"}
        out = {"eventsSameNone": _event_lines(a_none, s_none) == e_020,
               "eventsSameEmpty": _event_lines(a_empty, s_empty) == e_020,
               "resultSame": res(r_none) == r_020 and res(r_empty) == r_020,
               "stateDiff": diff}
        act = a_none
    elif scenario == "writer":
        rg_store.commit(act, {}, CTX, _event(), None, NOW)
        w = _state(act)["meta"].get("writer")
        pat = (((_load(STATE_SCHEMA)["properties"]["meta"]["properties"]).get("writer") or {}).get("pattern"))
        out = {"writer": w, "writerOk": w == rg_runs.WRITER,
               "pattern": bool(isinstance(w, str) and pat and re.search(pat, w))}
    else:
        raise ValueError("unknown scenario " + str(scenario))
    out["schemaOk"] = not _schema_errors(_state(act))
    return out


# ---------------------------------------------------------------- cycle escalation stays neutral (D-2b-10)

def _v2_state(escalation):
    st = _import("rg_runs").migrate(_load(SAMPLE_V1))
    st["escalation"] = escalation
    return st


def _run_stop(root, name, state, stdin):
    act = _fresh_act(root, name)
    proj = os.path.dirname(act)
    os.makedirs(_sdir(act))
    with open(os.path.join(_sdir(act), "state.json"), "w", encoding="utf-8") as f:
        json.dump(state, f)
    env = dict(os.environ)
    for k in ("RUNGUARD", "RUNGUARD_BREAKER"):
        env.pop(k, None)
    env["CLAUDE_PROJECT_DIR"] = proj
    p = subprocess.run([sys.executable, os.path.join(HOOKS_DIR, "breaker.py"), "stop"], cwd=proj, env=env,
                       input=json.dumps(dict(stdin, cwd=proj)).encode("utf-8"), capture_output=True,
                       timeout=PROC_TIMEOUT)
    st = _state(act)
    last = json.loads(_event_lines(act, st).decode("utf-8").splitlines()[-1])
    return {"exit": p.returncode, "stdout": p.stdout.decode("utf-8", "replace"),
            "action": last.get("action"), "summary": last.get("summary"),
            "circuitBreaker": st.get("circuitBreaker"), "status": (st.get("run") or {}).get("status")}


def cycle_neutral(root):
    rg_breaker, rg_caps = _import("rg_breaker"), _import("rg_caps")
    cyc = {"reason": "cycle", "at": NOW, "scope": "agent", "agentId": "agent-a1"}
    stdin = {"hook_event_name": "Stop", "session_id": SESSION, "stop_hook_active": False}
    h_null = _run_stop(root, "null", _v2_state(None), stdin)
    h_cyc = _run_stop(root, "cycle", _v2_state(cyc), stdin)
    decide = {}
    same_decide = True
    caps = dict(rg_caps.as_dict())
    for mode, c in (("observe", caps), ("block", dict(caps, BLOCK_MODE_SHIPPABLE=True))):
        res = []
        for esc in (None, cyc):
            action, st, slots = rg_breaker.decide("Stop", stdin, _v2_state(esc), {"mode": mode}, c, mode, 5, NOW)
            st = {k: v for k, v in st.items() if k != "escalation"}
            res.append((action, st, slots))
        decide[mode] = res[0][0]
        same_decide = same_decide and _json_eq(list(res[0]), list(res[1]))
    keys = ("exit", "stdout", "action", "summary", "circuitBreaker", "status")
    return {"sameHook": all(_json_eq(h_null[k], h_cyc[k]) for k in keys), "sameDecide": same_decide,
            "hook": {k: h_null[k] for k in ("exit", "stdout", "action")}, "decide": decide}
