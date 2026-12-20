#!/usr/bin/env python
"""Hook test helper (act-prd-phase2b design 2.3, TASK-03): event line contract v1/v2 for pyfunc cases.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); imports stdlib, the harness validator (scripts/hooktest_ext.py, read only) and the
runguard module rg_events, always at call time through importlib so that a pyfunc "value:" patch applied before the
call is what the helper sees. The harness validator has no oneOf/$ref, so the combined schema event-line.schema.json
is checked for shape here (oneof_shape) and lines are validated by branching on "v" (event_lines). The two branches
carry disjoint "v" constants, so branching on v and oneOf accept the same lines.

  sha1(path)                {"sha1": hex} of the file bytes ({"sha1": null} when it cannot be read).
  enum_sync(schema=None)    {"mismatch": [..]} names whose copies disagree between rg_events and event.v2.schema.json:
                              "VERSION"  rg_events.VERSION and the v const
                              "EVENTS"   rg_events.EVENTS and the event enum (same items, same order)
                              "ACTIONS"  rg_events.ACTIONS and the action enum (same items, same order, null = None)
                              "KEYS"     rg_events.KEYS and the schema required list (same items, same order)
  event_lines(path, v1=None, v2=None)
                            {"bad": [[line, reason], ..], "lines": n, "versions": {"1": n1, "2": n2}}: every
                            non-empty line must be a JSON object whose "v" is 1 (validated with event.schema.json) or
                            2 (event.v2.schema.json); any other v, a non-object or broken JSON is bad.
  oneof_shape(path=None)    {"refs": [..], "missing": [..], "vConsts": [..], "disjoint": bool, "extraKeys": [..]}
                            for event-line.schema.json: the oneOf $ref targets (resolved next to the file), the ones
                            that do not exist, each target's v const, whether those consts are pairwise different,
                            and top-level keys other than $schema, $id, title, description, oneOf.
  build_probe(event, session_id, agent_id, tool_name, now, prompt_id, fields=None)
                            {"keys": [..], "line": {..}, "errors": [..]}: rg_events.build(...) result, its key order
                            and its errors against event.v2.schema.json ([] = valid).
Relative file paths resolve against the repository root.
"""
import hashlib
import importlib
import json
import os
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(REPO, "scripts")
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
SCHEMAS = os.path.join(REPO, "docs", "prd-ecosystem", "schemas")
V1_SCHEMA = os.path.join(SCHEMAS, "event.schema.json")
V2_SCHEMA = os.path.join(SCHEMAS, "event.v2.schema.json")
LINE_SCHEMA = os.path.join(SCHEMAS, "event-line.schema.json")
LINE_KEYS = ("$schema", "$id", "title", "description", "oneOf")
_MISSING = object()


def _import(name, where):
    if where not in sys.path:
        sys.path.append(where)
    return importlib.import_module(name)


def _path(p):
    return p if os.path.isabs(p) else os.path.join(REPO, p)


def _load(p):
    with open(_path(p), encoding="utf-8") as f:
        return json.load(f)


def _jsonish(seq):
    """Constants as JSON values: tuples become lists, so a patched JSON list compares like the original tuple."""
    return list(seq) if isinstance(seq, (list, tuple)) else seq


def _same(a, b):
    ext = _import("hooktest_ext", SCRIPTS)
    return ext.json_equal(a, b)


def sha1(path):
    try:
        with open(_path(path), "rb") as f:
            return {"sha1": hashlib.sha1(f.read()).hexdigest()}
    except OSError:
        return {"sha1": None}


def enum_sync(schema=None):
    ev = _import("rg_events", HOOKS_DIR)
    sch = _load(schema or V2_SCHEMA)
    props = sch.get("properties") or {}
    pairs = (
        ("VERSION", getattr(ev, "VERSION", _MISSING), (props.get("v") or {}).get("const", _MISSING)),
        ("EVENTS", _jsonish(getattr(ev, "EVENTS", _MISSING)), (props.get("event") or {}).get("enum", _MISSING)),
        ("ACTIONS", _jsonish(getattr(ev, "ACTIONS", _MISSING)), (props.get("action") or {}).get("enum", _MISSING)),
        ("KEYS", _jsonish(getattr(ev, "KEYS", _MISSING)), sch.get("required", _MISSING)),
    )
    mismatch = [name for name, a, b in pairs if a is _MISSING or b is _MISSING or not _same(a, b)]
    return {"mismatch": mismatch}


def event_lines(path, v1=None, v2=None):
    ext = _import("hooktest_ext", SCRIPTS)
    schemas = {1: _load(v1 or V1_SCHEMA), 2: _load(v2 or V2_SCHEMA)}
    bad, counts, n = [], {"1": 0, "2": 0}, 0
    try:
        with open(_path(path), encoding="utf-8") as f:
            text = f.read()
    except OSError as e:
        return {"bad": [[0, "unreadable: %s" % type(e).__name__]], "lines": 0, "versions": counts}
    for no, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        n += 1
        try:
            obj = json.loads(line)
        except ValueError:
            bad.append([no, "not JSON"])
            continue
        if not isinstance(obj, dict):
            bad.append([no, "not an object"])
            continue
        v = obj.get("v")
        key = v if isinstance(v, int) and not isinstance(v, bool) else None
        if key not in schemas:
            bad.append([no, "unknown v %r" % (v,)])
            continue
        errs = ext.validate(obj, schemas[key])
        if errs:
            bad.append([no, "; ".join(errs[:3])])
            continue
        counts[str(key)] += 1
    return {"bad": bad, "lines": n, "versions": counts}


def oneof_shape(path=None):
    p = _path(path or LINE_SCHEMA)
    sch = _load(p)
    base = os.path.dirname(p)
    branches = sch.get("oneOf") if isinstance(sch.get("oneOf"), list) else []
    refs, missing, consts = [], [], []
    for b in branches:
        ref = b.get("$ref") if isinstance(b, dict) else None
        refs.append(ref)
        target = os.path.join(base, ref) if isinstance(ref, str) else None
        if target is None or not os.path.isfile(target):
            missing.append(ref)
            consts.append(None)
            continue
        consts.append(((_load(target).get("properties") or {}).get("v") or {}).get("const"))
    disjoint = len(consts) >= 2 and None not in consts and \
        all(not _same(consts[i], consts[j]) for i in range(len(consts)) for j in range(i + 1, len(consts)))
    extra = sorted(k for k in sch if k not in LINE_KEYS)
    return {"refs": refs, "missing": missing, "vConsts": consts, "disjoint": disjoint, "extraKeys": extra}


def build_probe(event, session_id, agent_id, tool_name, now, prompt_id, fields=None):
    ext = _import("hooktest_ext", SCRIPTS)
    ev = _import("rg_events", HOOKS_DIR)
    line = ev.build(event, session_id, agent_id, tool_name, now, prompt_id, **(fields or {}))
    return {"keys": list(line), "line": line, "errors": ext.validate(line, _load(V2_SCHEMA))}
