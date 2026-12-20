#!/usr/bin/env python
"""Hook test helper A (act-prd-phase2 design 2.3, TASK-02): constant agreement and generic probes for pyfunc cases.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); imports only stdlib and the runguard hook modules (rg_*, breaker), always at call
time through importlib so that a pyfunc "value:" patch applied before the call is what the helper sees.

  check(schema=None)        {"mismatch": [..]} names whose copies disagree:
                              "SIGNAL_IDS"           rg_core, rg_runs, rg_breaker SIGNAL_IDS and the state schema
                                                     circuitBreaker.requiredSignals items enum
                              "REASONS"              rg_breaker, breaker REASONS and the escalation.reason enum
                              "STATE_SCHEMA_VERSION" rg_runs.SCHEMA_VERSION and the schemaVersion const
                            Only invariants that hold in both runguard 0.1.5 and 0.2.0 are compared.
  attrs(spec)               {"<mod>.<name>": JSON value | "<absent>"}; spec is a dotted name or a list of them.
                            Tuples become lists, sets sorted lists, other non-JSON objects "<type:Name>".
  ast_refs(file, func, names)  {name: bool}: the name appears as a Name id or an Attribute attr inside the first
                            function (or async function) called func; {"error": "no function <func>"} otherwise.
  errcount(act, offset=0, lines=None, pad_bytes=0, trailing_newline=True)
                            {"count", "size"} from rg_log.errors_since(act, offset). With lines (or pad_bytes) the
                            helper first writes <act>/hook-errors.log: pad_bytes bytes of ConfigWarning lines, then
                            lines joined by "\\n" (a final "\\n" unless trailing_newline is false).
  pure_call(module, func, arg_path)
                            {"inputUnchanged", "idempotent", "raised", "message"} for func(<JSON at arg_path>):
                            the input is unchanged after the call, f(f(x)) == f(x), and the exception (if any).
Relative file paths resolve against the repository root, then plugins/runguard/hooks.
"""
import ast
import copy
import importlib
import json
import os
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
STATE_SCHEMA = os.path.join(REPO, "docs", "prd-ecosystem", "schemas", "state.schema.json")
ABSENT = "<absent>"
LOG_NAME = "hook-errors.log"
PAD_TS = "2026-01-01T00:00:00Z"
PAD_SHA = "0123abcd"
PAD_LINE_MAX = 200
_MISSING = object()


def _import(name):
    if HOOKS_DIR not in sys.path:
        sys.path.append(HOOKS_DIR)
    return importlib.import_module(name)


def _path(p):
    if os.path.isabs(p):
        return p
    for base in (REPO, HOOKS_DIR):
        cand = os.path.join(base, p)
        if os.path.exists(cand):
            return cand
    return os.path.join(REPO, p)


def _json(v):
    if v is None or isinstance(v, (bool, int, float, str)):
        return v
    if isinstance(v, (list, tuple)):
        return [_json(x) for x in v]
    if isinstance(v, (set, frozenset)):
        items = [_json(x) for x in v]
        return sorted(items, key=lambda x: json.dumps(x, sort_keys=True))
    if isinstance(v, dict):
        return {str(k): _json(x) for k, x in v.items()}
    return "<type:%s>" % type(v).__name__


def _schema_node(schema, path):
    node = schema
    for seg in path:
        if not isinstance(node, dict) or seg not in node:
            return _MISSING
        node = node[seg]
    return node


def check(schema=None):
    """Names whose copies disagree (module constants against each other and against the state schema)."""
    with open(_path(schema) if schema else STATE_SCHEMA, encoding="utf-8") as f:
        doc = json.load(f)
    rg_core, rg_runs, rg_breaker, breaker = (_import(n) for n in ("rg_core", "rg_runs", "rg_breaker", "breaker"))
    sig_enum = _schema_node(doc, ("properties", "circuitBreaker", "properties", "requiredSignals", "items", "enum"))
    rsn_enum = _schema_node(doc, ("properties", "escalation", "properties", "reason", "enum"))
    ver_const = _schema_node(doc, ("properties", "schemaVersion", "const"))
    groups = (
        ("SIGNAL_IDS", [getattr(rg_core, "SIGNAL_IDS", _MISSING), getattr(rg_runs, "SIGNAL_IDS", _MISSING),
                        getattr(rg_breaker, "SIGNAL_IDS", _MISSING), sig_enum]),
        ("REASONS", [getattr(rg_breaker, "REASONS", _MISSING), getattr(breaker, "REASONS", _MISSING), rsn_enum]),
        ("STATE_SCHEMA_VERSION", [getattr(rg_runs, "SCHEMA_VERSION", _MISSING), ver_const]),
    )
    mismatch = []
    for name, values in groups:
        if any(v is _MISSING for v in values):
            mismatch.append(name)
            continue
        norm = [json.dumps(_json(v), sort_keys=True) for v in values]
        if len(set(norm)) != 1:
            mismatch.append(name)
    return {"mismatch": mismatch}


def attrs(spec):
    """{"<mod>.<name>": value or "<absent>"} for each dotted name in spec (a string or a list of strings)."""
    names = [spec] if isinstance(spec, str) else list(spec or [])
    out = {}
    for dotted in names:
        if not isinstance(dotted, str) or "." not in dotted:
            raise ValueError("attrs needs <module>.<name>: %r" % (dotted,))
        mod_name, _, attr = dotted.rpartition(".")
        v = getattr(_import(mod_name), attr, _MISSING)
        out[dotted] = ABSENT if v is _MISSING else _json(v)
    return out


def ast_refs(file, func, names):
    """{name: bool}: whether each name is referenced (Name id or Attribute attr) inside function func of file."""
    with open(_path(file), encoding="utf-8") as f:
        tree = ast.parse(f.read(), filename=file)
    target = None
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == func:
            target = node
            break
    if target is None:
        return {"error": "no function %s" % func}
    seen = set()
    for node in ast.walk(target):
        if isinstance(node, ast.Name):
            seen.add(node.id)
        elif isinstance(node, ast.Attribute):
            seen.add(node.attr)
    return {n: n in seen for n in ([names] if isinstance(names, str) else names)}


def _pad_lines(pad_bytes):
    """ConfigWarning lines of exactly pad_bytes bytes in total (each ends with a newline; 200 to 399 bytes
    when pad_bytes >= 200, so every line stays under rg_log.MAX_LINE)."""
    if pad_bytes <= 0:
        return b""
    head, tail = "%s record ConfigWarning pad." % PAD_TS, " cfg=%s\n" % PAD_SHA
    fixed = len(head) + len(tail)
    least = fixed + 1
    if pad_bytes < least:
        raise ValueError("pad_bytes must be 0 or at least %d" % least)
    n = max(1, pad_bytes // PAD_LINE_MAX)
    while pad_bytes // n < least:
        n -= 1
    sizes = [pad_bytes // n] * n
    for i in range(pad_bytes - sum(sizes)):
        sizes[i] += 1
    return "".join(head + "x" * (s - fixed) + tail for s in sizes).encode("ascii")


def errcount(act, offset=0, lines=None, pad_bytes=0, trailing_newline=True):
    """{"count", "size"} = rg_log.errors_since(act, offset), after writing <act>/hook-errors.log when asked."""
    if lines is not None or pad_bytes:
        os.makedirs(act, exist_ok=True)
        body = "\n".join(lines or [])
        if lines and trailing_newline:
            body += "\n"
        with open(os.path.join(act, LOG_NAME), "wb") as f:
            f.write(_pad_lines(int(pad_bytes)) + body.encode("utf-8"))
    count, size = _import("rg_log").errors_since(act, offset)
    return {"count": count, "size": size}


def pure_call(module, func, arg_path):
    """Purity probe: func(x) leaves x unchanged and f(f(x)) == f(x); x is the JSON document at arg_path."""
    with open(_path(arg_path), encoding="utf-8") as f:
        arg = json.load(f)
    fn = _import(module)
    for part in func.split("."):
        fn = getattr(fn, part)
    before = copy.deepcopy(arg)
    out = {"inputUnchanged": None, "idempotent": None, "raised": None, "message": None}
    try:
        first = fn(arg)
    except Exception as e:
        out.update(inputUnchanged=arg == before, raised=type(e).__name__, message=str(e)[:300])
        return out
    out["inputUnchanged"] = arg == before
    try:
        again = fn(copy.deepcopy(first))
    except Exception as e:
        out.update(idempotent=False, raised=type(e).__name__, message=str(e)[:300])
        return out
    out["idempotent"] = _json(again) == _json(first)
    return out
