#!/usr/bin/env python
"""Hook test helper (act-prd-phase2c design 2.10, 5.2, TASK-10): the edit entry point and its decision registry.

  registry()
      {"plan": "A" | "B", "edit": [[name, module, switch], ...], "order": [feature names in registry order],
       "workspace": [name, module, points, switch, owned] | None, "workspaceAfterChain": bool}
      Plan A reads rg_feat.FEATURES (rows whose points contain "edit"); Plan B (no rg_feat.decide) reads
      edit.EDIT_FEATURES of the same shape, so the cases are the same under both plans.
  modules_after(stdin, env=None, cwd=None, args=("check",))
      Runs plugins/runguard/hooks/edit.py in a child process with runpy.run_path (run_name "__main__", SystemExit
      caught), stdin = the JSON of `stdin` (a str is sent as is) and the environment = os.environ overlaid with env
      (a None value removes the variable). Returns {"modules": sorted rg_* module names loaded after the run,
      "stdout": what edit.py wrote, "exit": its exit code}.
  fast_path(stdin, env=None, cwd=None)   modules_after reduced to the HEAVY modules that were loaded (p2.edit.skel.fast.*)
  hookentry(hooks=None)                  hooks.json entries that run edit.py and every onFailure command
  combine(freeze, claims, switches=None) rg_feat.decide("edit") with fake feature modules: result and call order
  xkeys(record=None)                     x["..."] keys assigned in record.py _run_tool / _run_feature (ast)
  state_shape(root, sessions)            per-session events and state shape (keys and value types), p2.rec.c.startsame
Zero dependencies (Python stdlib).
"""
import json
import os
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
EDIT_PY = os.path.join(HOOKS_DIR, "edit.py")

_CHILD = r"""
import io, json, runpy, sys
path, args = sys.argv[1], sys.argv[2:]
sys.argv = [path] + args
buf = io.StringIO()
real = sys.stdout
sys.stdout = buf
code = 0
try:
    runpy.run_path(path, run_name="__main__")
except SystemExit as e:
    code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
finally:
    sys.stdout = real
mods = sorted(n for n in sys.modules if n.startswith("rg_"))
real.write(json.dumps({"modules": mods, "stdout": buf.getvalue(), "exit": code}))
"""


def _hooks_import():
    if HOOKS_DIR not in sys.path:
        sys.path.insert(0, HOOKS_DIR)


def registry():
    _hooks_import()
    import rg_feat
    if callable(getattr(rg_feat, "decide", None)):
        rows = list(rg_feat.FEATURES)
        edit = [[r[0], r[1], r[3]] for r in rows if "edit" in r[2]]
        order = [r[0] for r in rows]
        ws = [r for r in rows if r[0] == "workspace"]
        workspace = [ws[0][0], ws[0][1], list(ws[0][2]), ws[0][3], list(ws[0][4])] if ws else None
        after = bool(ws) and "chain" in order and order.index("workspace") > order.index("chain")
        return {"plan": "A", "edit": edit, "order": order, "workspace": workspace, "workspaceAfterChain": after}
    import edit as edit_mod   # Plan B (design 5.2)
    rows = [list(r) for r in getattr(edit_mod, "EDIT_FEATURES", ())]
    return {"plan": "B", "edit": rows, "order": [r[0] for r in rows], "workspace": None,
            "workspaceAfterChain": False}


def modules_after(stdin, env=None, cwd=None, args=("check",)):
    data = stdin if isinstance(stdin, str) else json.dumps(stdin)
    child_env = dict(os.environ)
    for k, v in (env or {}).items():
        if v is None:
            child_env.pop(k, None)
        else:
            child_env[k] = str(v)
    child_env["PYTHONIOENCODING"] = "utf-8"
    proc = subprocess.run([sys.executable, "-c", _CHILD, EDIT_PY] + [str(a) for a in args],
                          input=data.encode("utf-8"), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          env=child_env, cwd=cwd or None, timeout=60)
    try:
        return json.loads(proc.stdout.decode("utf-8"))
    except ValueError:
        return {"modules": None, "stdout": None, "exit": None,
                "error": proc.stderr.decode("utf-8", "replace")[-500:]}


# ---------------------------------------------------------------- p2_edit_skel / p2_rec_c helpers

HOOKS_JSON = os.path.join(HOOKS_DIR, "hooks.json")
RECORD_PY = os.path.join(HOOKS_DIR, "record.py")
EDIT_MATCHER_TOOLS = ("Edit", "Write", "MultiEdit", "NotebookEdit")
HEAVY = ("rg_feat", "rg_freeze", "rg_claims", "rg_store")


def hookentry(hooks=None):
    """PreToolUse entries of hooks.json that run edit.py, and every command that carries onFailure.

    {"editEntries": [{"matcher", "commands": [command], "onFailure": [values]}], "editTools": bool (some entry's
    matcher names exactly EDIT_MATCHER_TOOLS), "onFailure": [[event, command]]}."""
    path = hooks or HOOKS_JSON
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    entries, on_failure = [], []
    for event, groups in (data.get("hooks") or {}).items():
        for g in groups or []:
            hs = [h for h in ((g or {}).get("hooks") or []) if isinstance(h, dict)]
            for h in hs:
                if "onFailure" in h:
                    on_failure.append([event, h.get("command")])
            cmds = [h.get("command") for h in hs if "/hooks/edit.py" in str(h.get("command"))]
            if cmds:
                entries.append({"event": event, "matcher": g.get("matcher"), "commands": cmds,
                                "onFailure": [h.get("onFailure") for h in hs if "onFailure" in h]})
    tools = any(sorted(str(e["matcher"]).split("|")) == sorted(EDIT_MATCHER_TOOLS) for e in entries)
    return {"editEntries": entries, "editTools": tools, "onFailure": on_failure}


def combine(freeze, claims, switches=None):
    """rg_feat.decide("edit", x) with fake rg_freeze / rg_claims modules whose decide_edit returns the given
    [decision, rule] pair (None for no decision). {"res": decide result, "calls": [feature names in call order]}."""
    import sys
    import types
    _hooks_import()
    import rg_feat
    calls = []

    def fake(name, value):
        mod = types.ModuleType("rg_" + name)

        def decide_edit(x):
            calls.append(name)
            return tuple(value) if value is not None else (None, None)

        mod.decide_edit = decide_edit
        return mod

    names = ("rg_freeze", "rg_claims")
    saved = {k: sys.modules.get(k) for k in names}
    sys.modules["rg_freeze"], sys.modules["rg_claims"] = fake("freeze", freeze), fake("claims", claims)
    try:
        sw = {"freeze": True, "claims": True}
        sw.update(switches or {})
        res = rg_feat.decide("edit", rg_feat.make_x("edit", switches=sw))
    finally:
        for k, v in saved.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v
    return {"res": res, "calls": calls}


def fast_path(stdin, env=None, cwd=None, args=("check",)):
    """modules_after() reduced to the heavy modules: {"heavy": loaded names among HEAVY, "stdout", "exit"}."""
    r = modules_after(stdin, env=env, cwd=cwd, args=args)
    mods = r.get("modules")
    return {"heavy": None if mods is None else [m for m in mods if m in HEAVY], "stdout": r.get("stdout"),
            "exit": r.get("exit"), "error": r.get("error")}


def _subscript_key(node):
    """'k' for x["k"] (ast.Subscript on the name x with a string constant), otherwise None."""
    import ast
    if not (isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name) and node.value.id == "x"):
        return None
    sl = node.slice
    if isinstance(sl, ast.Constant) and isinstance(sl.value, str):
        return sl.value
    return None


def xkeys(record=None):
    """{function name: sorted x["..."] keys assigned in it} for record.py's _run_tool (post / fail) and
    _run_feature (pre / start / compact), read with ast."""
    import ast
    path = record or RECORD_PY
    with open(path, encoding="utf-8") as f:
        tree = ast.parse(f.read(), filename=path)
    out = {}
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name in ("_run_tool", "_run_feature"):
            keys = set()
            for sub in ast.walk(node):
                if isinstance(sub, ast.Assign):
                    for t in sub.targets:
                        elts = t.elts if isinstance(t, (ast.Tuple, ast.List)) else [t]
                        for e in elts:
                            k = _subscript_key(e)
                            if k is not None:
                                keys.add(k)
            out[node.name] = sorted(keys)
    return out


def _shape(v):
    if isinstance(v, dict):
        return {k: _shape(v[k]) for k in sorted(v)}
    if isinstance(v, list):
        return [_shape(x) for x in v]
    return type(v).__name__


def state_shape(root, sessions, act=".act"):
    """Per session: event count, event names, log lines and the state shape (keys and value types, no values).
    {"nEvents": [..], "events": [[..]], "logLines": [..], "same": bool (all shapes equal), "keys": top-level state
    keys of the first session, "workspace": [bool per session: some state value carries a "workspace" key]}."""
    import hashlib
    import sys
    scripts = os.path.dirname(os.path.abspath(__file__))
    if scripts not in sys.path:
        sys.path.insert(0, scripts)
    import hooktest_entry
    shapes, n_events, events, logs, ws = [], [], [], [], []
    for s in sessions:
        view = hooktest_entry.act_view(root, s, act)
        n_events.append(view["nEvents"])
        events.append([e.get("event") for e in view["events"]])
        logs = view["logLines"]
        sp = os.path.join(root, act, "sessions", hashlib.sha1(str(s).encode("utf-8")).hexdigest()[:16], "state.json")
        st = {}
        if os.path.isfile(sp):
            with open(sp, encoding="utf-8") as f:
                st = json.load(f)
        shapes.append(_shape(st))
        ws.append('"workspace"' in json.dumps(st))
    return {"nEvents": n_events, "events": events, "logLines": logs, "same": all(s == shapes[0] for s in shapes),
            "keys": sorted(shapes[0]) if shapes and isinstance(shapes[0], dict) else [], "workspace": ws}


if __name__ == "__main__":
    print(json.dumps(registry(), sort_keys=True))
