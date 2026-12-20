"""Approximate token total per run and one budget_warn (REQ-013, design 2.4(b)).

on_post(state, x): for an Agent / Task PostToolUse, x["response"]["totalTokens"] is added to state["tokens"]
["approxTotal"] when it is an int >= 0 that is not a bool (strings, negatives, floats, bools and missing values are
ignored and leave the state untouched). The total covers subagent results only ("excludes the main session").
When x["cfg"]["tokens"]["warnAt"] is an int >= 1 and the total reaches it for the first time in the run, one
emit("budget_warn") is made and tokens.warned becomes True, so later results add nothing more. Warning only: nothing
is blocked and nothing is printed (the hook's stdout stays empty).

state["tokens"] = {"approxTotal": int >= 0, "warned": bool} is a run-scoped optional v2 field: a new run (startup /
clear) starts without it (rg_runs._new_state keeps meta only), resume keeps it.

Pure module: no files, time, environment or stdin; everything arrives in x.
Imports only the standard library and rg_events / rg_signals / rg_mask (case p2.hooks.skel.imports).
"""

AGENT_TOOLS = ("Agent", "Task")


def _count(v):
    """v when it is an int >= 0 and not a bool, else None."""
    if isinstance(v, bool) or not isinstance(v, int) or v < 0:
        return None
    return v


def _warn_at(cfg):
    """cfg tokens.warnAt when it is an int >= 1 (not a bool), else None."""
    sec = cfg.get("tokens") if isinstance(cfg, dict) else None
    v = sec.get("warnAt") if isinstance(sec, dict) else None
    if isinstance(v, bool) or not isinstance(v, int) or v < 1:
        return None
    return v


def _tokens(state):
    """state["tokens"] in its schema shape (a malformed value starts over at zero, not warned)."""
    t = state.get("tokens")
    if (isinstance(t, dict) and _count(t.get("approxTotal")) is not None
            and isinstance(t.get("warned"), bool)):
        return {"approxTotal": t["approxTotal"], "warned": t["warned"]}
    return {"approxTotal": 0, "warned": False}


def on_post(state, x):
    if not isinstance(state, dict) or not isinstance(x, dict) or x.get("tool") not in AGENT_TOOLS:
        return None
    resp = x.get("response")
    n = _count(resp.get("totalTokens")) if isinstance(resp, dict) else None
    if n is None:
        return None
    t = _tokens(state)
    t["approxTotal"] += n
    limit = _warn_at(x.get("cfg"))
    if limit is not None and not t["warned"] and t["approxTotal"] >= limit:
        t["warned"] = True
        emit = x.get("emit")
        if callable(emit):
            emit("budget_warn", "budget_warn " + str(t["approxTotal"]))
    state["tokens"] = t
    return None
