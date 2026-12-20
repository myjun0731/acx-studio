#!/usr/bin/env python
"""Hook test helper (act-prd-phase2b design D-2b-04, TASK-06): entry point consistency for pyfunc cases.

  entrymap(hooks=None, record=None, breaker=None, events=None, static=None)
      {"mismatch": [..], "record": [modes], "breaker": [modes], "other": n, "expectOther": n} where the inputs are
      hooks.json (default plugins/runguard/hooks/hooks.json), record.py / breaker.py / rg_events.py (default the
      plugin's hooks directory) and static.jsonl (default scripts/hook_tests/static.jsonl). A mismatch line is added
      when
        - a hooks.json command runs record.py / breaker.py with a mode missing from record.MODES / breaker.EVENTS,
          or under a hook event other than record.EVENT_BY_MODE[mode] / breaker.EVENTS[mode];
        - a record.MODES / breaker.EVENTS mode has no hooks.json command;
        - a hook event of hooks.json is not in rg_events.EVENTS (event v2 enum);
        - a non-gate command does not match OTHER_RX of the static.command case (static.jsonl sx.py);
        - the number of non-gate commands differs from the static.command expectation "other".
  loglines()
      {"hooks": rg_log.HOOKS, "lineRe": rg_log.LINE_RE, "feature": bool} where feature tells whether a feature error
      line written by rg_log.error(act, "record", "RuntimeError", now) matches LINE_RE (p2.hooks.skel.loglines).
  restore_probe()
      rg_feat.run("pre", ...) with fake rg_chain (changes its owned keys, emits, then raises) and rg_cache (changes
      chain, emits) modules: {"errors", "state", "emits"} (p2.hooks.skel.restore).
  act_view(root, session="s1", act=".act")
      Summary of a case act directory for steps cases: events (sorted by seq; v, event, action, promptId, tool_name,
      unitId, summary), nEvents, vs (sorted distinct v values), eventBad (event schema problems), logLines (hook-errors.log
      lines without the timestamp), logMatch (every log line matches rg_log.LINE_RE), state (selected keys).
Zero dependencies (Python stdlib). entrymap reads the runguard modules with ast (literal constants), never imports
them; the other helpers import them from the plugin's hooks directory.
Relative paths resolve against the repository root; a missing or unreadable input becomes one mismatch line.
"""
import ast
import json
import os
import re

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
HOOKS_JSON = os.path.join(HOOKS_DIR, "hooks.json")
STATIC_CASES = os.path.join(REPO, "scripts", "hook_tests", "static.jsonl")
STATIC_CASE_ID = "static.command"
_CMD_RE = re.compile(r'/hooks/(record|breaker)\.py"\s+([A-Za-z0-9_-]+)')
_OTHER_RX_RE = re.compile(r"^OTHER_RX = re\.compile\((r'.*')\)\s*$", re.M)


def _path(p, default):
    if p is None:
        return default
    return p if os.path.isabs(p) else os.path.join(REPO, p)


def _constants(path, names):
    """{name: literal value} of module-level assignments in a Python file (ast.literal_eval)."""
    with open(path, encoding="utf-8") as f:
        tree = ast.parse(f.read(), filename=path)
    out = {}
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for t in node.targets:
                if isinstance(t, ast.Name) and t.id in names:
                    out[t.id] = ast.literal_eval(node.value)
    return out


def _commands(path):
    """[(event, command)] of every hooks.json command hook."""
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    out = []
    for event, groups in (data.get("hooks") or {}).items():
        for g in groups or []:
            for h in (g or {}).get("hooks") or []:
                cmd = h.get("command") if isinstance(h, dict) else None
                out.append((event, cmd if isinstance(cmd, str) else ""))
    return out


def _static_command(path):
    """(OTHER_RX compiled, expected other count) from the static.command case."""
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            case = json.loads(line)
            if case.get("id") != STATIC_CASE_ID:
                continue
            src = (((case.get("setup") or {}).get("files") or {}).get("sx.py")) or ""
            m = _OTHER_RX_RE.search(src)
            rx = re.compile(ast.literal_eval(m.group(1))) if m else None
            other = (((case.get("expect") or {}).get("returns")) or {}).get("other")
            return rx, other
    return None, None


def entrymap(hooks=None, record=None, breaker=None, events=None, static=None, edit=None):
    # act-prd-phase2c TASK-10: edit.py (modes edit.MODES, hook events edit.EVENT_BY_MODE) is a third fail-open script
    cmd_re = re.compile(r'/hooks/(record|breaker|edit)\.py"\s+([A-Za-z0-9_-]+)')
    hooks = _path(hooks, HOOKS_JSON)
    record = _path(record, os.path.join(HOOKS_DIR, "record.py"))
    breaker = _path(breaker, os.path.join(HOOKS_DIR, "breaker.py"))
    events = _path(events, os.path.join(HOOKS_DIR, "rg_events.py"))
    edit = _path(edit, os.path.join(HOOKS_DIR, "edit.py"))
    static = _path(static, STATIC_CASES)
    mismatch = []
    try:
        cmds = _commands(hooks)
    except (OSError, ValueError, AttributeError) as e:
        return {"mismatch": ["hooks.json unreadable: %s" % type(e).__name__], "record": [], "breaker": [],
                "edit": [], "other": 0, "expectOther": None}
    try:
        rc = _constants(record, ("MODES", "EVENT_BY_MODE"))
        bc = _constants(breaker, ("EVENTS",))
        ec = _constants(events, ("EVENTS",))
        dc = _constants(edit, ("MODES", "EVENT_BY_MODE"))
    except (OSError, ValueError, SyntaxError) as e:
        rc, bc, ec, dc = {}, {}, {}, {}
        mismatch.append("module constants unreadable: %s" % type(e).__name__)
    try:
        other_rx, expect_other = _static_command(static)
    except (OSError, ValueError, SyntaxError) as e:
        other_rx, expect_other = None, None
        mismatch.append("static.jsonl unreadable: %s" % type(e).__name__)

    rec_modes = tuple(rc.get("MODES") or ())
    rec_events = dict(rc.get("EVENT_BY_MODE") or {})
    brk_events = dict(bc.get("EVENTS") or {})
    ev_enum = tuple(ec.get("EVENTS") or ())
    edit_modes = tuple(dc.get("MODES") or ())
    edit_events = dict(dc.get("EVENT_BY_MODE") or {})
    if not rec_modes:
        mismatch.append("record.MODES missing")
    if not brk_events:
        mismatch.append("breaker.EVENTS missing")
    if not ev_enum:
        mismatch.append("rg_events.EVENTS missing")
    if not edit_modes:
        mismatch.append("edit.MODES missing")
    if other_rx is None:
        mismatch.append("static.command OTHER_RX missing")

    seen = {"record": set(), "breaker": set(), "edit": set()}
    other = 0
    for event, cmd in cmds:
        if ev_enum and event not in ev_enum:
            mismatch.append("%s: hook event not in rg_events.EVENTS" % event)
        if "/hooks/gate.py" in cmd:
            continue
        other += 1
        if other_rx is not None and not other_rx.match(cmd):
            mismatch.append("%s: command does not match OTHER_RX" % event)
        m = cmd_re.search(cmd)
        if m is None:
            mismatch.append("%s: not a record.py / breaker.py / edit.py command" % event)
            continue
        script, mode = m.group(1), m.group(2)
        seen[script].add(mode)
        if script == "edit":
            if mode not in edit_modes:
                mismatch.append("%s: edit.py %s not in edit.MODES" % (event, mode))
            elif edit_events.get(mode) != event:
                mismatch.append("%s: edit.py %s maps to %s" % (event, mode, edit_events.get(mode)))
        elif script == "record":
            if mode not in rec_modes:
                mismatch.append("%s: record.py %s not in record.MODES" % (event, mode))
            elif rec_events.get(mode) != event:
                mismatch.append("%s: record.py %s maps to %s" % (event, mode, rec_events.get(mode)))
        else:
            if mode not in brk_events:
                mismatch.append("%s: breaker.py %s not in breaker.EVENTS" % (event, mode))
            elif brk_events.get(mode) != event:
                mismatch.append("%s: breaker.py %s maps to %s" % (event, mode, brk_events.get(mode)))
    for mode in rec_modes:
        if mode not in seen["record"]:
            mismatch.append("record.MODES %s: no hooks.json command" % mode)
        if mode not in rec_events:
            mismatch.append("record.MODES %s: no EVENT_BY_MODE entry" % mode)
    for mode in brk_events:
        if mode not in seen["breaker"]:
            mismatch.append("breaker.EVENTS %s: no hooks.json command" % mode)
    for mode in edit_modes:
        if mode not in seen["edit"]:
            mismatch.append("edit.MODES %s: no hooks.json command" % mode)
        if mode not in edit_events:
            mismatch.append("edit.MODES %s: no EVENT_BY_MODE entry" % mode)
    if expect_other != other:
        mismatch.append("static.command other %r != hooks.json %d" % (expect_other, other))
    return {"mismatch": mismatch, "record": sorted(seen["record"]), "breaker": sorted(seen["breaker"]),
            "edit": sorted(seen["edit"]), "other": other, "expectOther": expect_other}


def _hooks_import():
    import sys
    if HOOKS_DIR not in sys.path:
        sys.path.insert(0, HOOKS_DIR)


def loglines():
    import tempfile
    _hooks_import()
    import rg_log
    feature = False
    d = tempfile.mkdtemp(prefix="hooktest-loglines-")
    try:
        rg_log.error(d, "record", "RuntimeError", "2026-01-01T00:00:00.000Z")
        with open(os.path.join(d, rg_log.LOG_NAME), encoding="utf-8") as f:
            lines = f.read().splitlines()
        feature = len(lines) == 1 and re.match(rg_log.LINE_RE, lines[0]) is not None
    except OSError:
        feature = False
    finally:
        import shutil
        shutil.rmtree(d, ignore_errors=True)
    return {"hooks": list(rg_log.HOOKS), "lineRe": rg_log.LINE_RE, "feature": feature}


def restore_probe():
    import sys
    import types
    _hooks_import()
    import rg_feat

    chain = types.ModuleType("rg_chain")

    def chain_pre(state, x):
        state["chain"] = {"pending": [{"kind": "agent", "toolUseId": "bad"}]}
        state["units"].append({"unitId": "bad"})
        state["escalation"] = {"reason": "cycle"}
        x["emit"]("cycle", "cycle bad")
        raise RuntimeError("probe")

    chain.on_pre = chain_pre
    cache = types.ModuleType("rg_cache")

    def cache_pre(state, x):
        state["chain"]["cached"] = True
        x["emit"]("cache_hit", "cache_hit u1")

    cache.on_pre = cache_pre
    saved = {k: sys.modules.get(k) for k in ("rg_chain", "rg_cache")}
    sys.modules["rg_chain"], sys.modules["rg_cache"] = chain, cache
    try:
        state = {"chain": {"pending": []}, "units": [{"unitId": "u1"}]}
        emits = []
        x = rg_feat.make_x("pre", switches={}, emit=rg_feat.emitter(emits))
        errors = rg_feat.run("pre", state, x)
    finally:
        for k, v in saved.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v
    return {"errors": errors, "state": state, "keys": sorted(state), "emits": [list(e) for e in emits]}


def act_view(root, session="s1", act=".act"):
    import glob
    import hashlib
    import sys
    _hooks_import()
    import rg_log
    scripts = os.path.dirname(os.path.abspath(__file__))
    if scripts not in sys.path:
        sys.path.insert(0, scripts)
    import hooktest_events
    actp = os.path.join(root, act)
    sdir = os.path.join(actp, "sessions", hashlib.sha1(str(session).encode("utf-8")).hexdigest()[:16])
    evs, bad = [], []
    for p in sorted(glob.glob(os.path.join(sdir, "runs", "*", "events*.jsonl"))):
        bad += hooktest_events.event_lines(p)["bad"]
        with open(p, encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    evs.append(json.loads(line))
    evs.sort(key=lambda e: e.get("seq") if isinstance(e.get("seq"), int) else 0)
    keys = ("v", "event", "action", "promptId", "tool_name", "unitId", "summary")
    log = os.path.join(actp, rg_log.LOG_NAME)
    raw = []
    if os.path.isfile(log):
        with open(log, encoding="utf-8") as f:
            raw = f.read().splitlines()
    state = {}
    sp = os.path.join(sdir, "state.json")
    if os.path.isfile(sp):
        with open(sp, encoding="utf-8") as f:
            st = json.load(f)
        state = {k: st[k] for k in ("schemaVersion", "chain", "units", "escalation", "tokens", "counters") if k in st}
    return {"events": [{k: e.get(k) for k in keys} for e in evs], "nEvents": len(evs),
            "vs": sorted(set(e.get("v") for e in evs if isinstance(e.get("v"), int))), "eventBad": bad[:3],
            "logLines": [line.split(" ", 1)[1] if " " in line else line for line in raw],
            "logMatch": all(re.match(rg_log.LINE_RE, line) for line in raw), "state": state}


if __name__ == "__main__":
    print(json.dumps(entrymap(), sort_keys=True))
