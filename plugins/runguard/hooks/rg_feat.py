"""Feature registry: runs the 2b feature modules at a hook point with per-feature isolation (D-2b-11, design 2.4(a)).

run(point, state, x) -> list of error codes (exception type names). state is changed in place. The caller writes one
rg_log.error line per code ("record" or "breaker" hook) and carries on with its own record (fail-open).

Per feature, in the fixed FEATURES order:
  1. skip when the feature's switch (key in rg_core.switches(env), passed as x["switches"]) is False, or when the
     feature has no entry for this point;
  2. deep copy (JSON round trip) of the feature's owned top-level state keys (snapshot);
  3. import the module (lazily, only for features registered at this point) and call on_<point>(state, fx), where fx
     is x with emit / out replaced by buffers of that feature;
  4. on any exception (ImportError included): restore the snapshot, drop the feature's buffered emits and out lines,
     add type(e).__name__ to the result. Otherwise the buffers are forwarded to x["emit"] / x["out"].
run itself never raises: a failure of the runner skips the remaining features and returns its own code.

decide(point, x) (act-prd-phase2c design 2.3(g)): the stateless decision point of the edit hook. Every feature
registered at point is asked in FEATURES order through decide_<point>(x) -> (decision | None, rule | None); deny
returns at once (short circuit), otherwise deny > ask > None and the first of equal rank wins. A feature whose switch
is off is skipped; an import failure adds "ImportError", any other exception its type name, and that feature counts as
None. x["emit"] is passed as is (claim_conflict is the edit hook's base event action, not a derived action). The
session state is not touched (owned keys ()). decide never raises: a failure of the runner itself gives
{"decision": None, "rule": None, "feature": None, "errors": ["DecideError"]}.

Feature modules are pure (no files, time, environment): everything arrives through x. Contract keys of x are X_KEYS
(missing ones are None). Imports no rg_* module except rg_events (derived action names).

x["out"] carries plain text lines (str). The session point (act-prd-phase3 design 2.5) also carries result tuples:
rg_registry appends (verdict, ...) tuples that record.py renders with the fixed rg_core templates, so a feature never
builds the text of those lines. Anything else appended to out is dropped.
"""
import json

import rg_events

# name, module, points, switch key in rg_core.switches() (None: always on), owned top-level state keys
FEATURES = (
    ("chain", "rg_chain", ("pre", "start", "post", "fail"), "chain", ("chain", "units", "escalation")),
    ("cache", "rg_cache", ("pre",), "chain", ("chain",)),
    ("tokens", "rg_tokens", ("post",), None, ("tokens",)),
    ("compact", "rg_compact", ("compact",), "compact", ()),
    ("notify", "rg_notify", ("notify",), None, ("units", "exitCriteria", "exitCriteriaSeq")),
    # act-prd-phase2c (D-2c-08, 2.3(g)): edit decisions, then the worktree record (after the chain row)
    ("freeze", "rg_freeze", ("edit",), "freeze", ()),
    ("claims", "rg_claims", ("edit",), "claims", ()),
    ("workspace", "rg_wt", ("start", "post"), "chain", ("chain", "units")),
    # act-prd-phase3 (design 2.5): expected plugin registry diff at SessionStart; result tuples only, state untouched
    ("registry", "rg_registry", ("session",), "registry", ()),
)

POINTS = ("pre", "start", "post", "fail", "compact", "notify", "session")
DECIDE_POINTS = ("edit",)
DECISIONS = ("deny", "ask")
_RANK = {None: 0, "ask": 1, "deny": 2}

# x keys (design 2.4(a)); "switches" carries rg_core.switches(env) for the switch check (probe xinputs gap R-02).
# edit point keys and cwd / root (act-prd-phase2c design 2.3(j), probe-2b D2) follow the 2b keys; registry / inventory
# (act-prd-phase3 design 2.5) are the session point keys.
X_KEYS = ("point", "now", "seq", "cfg", "caps", "switches", "tool", "toolUseId", "agentId", "promptId", "agentType",
          "subagentType", "promptText", "head", "response", "noteText", "emit", "out",
          "nowEpoch", "root", "act", "nt", "path", "base", "sessionId", "freeze", "claimsIO", "cwd",
          "registry", "inventory")

_MISSING = object()


def make_x(point, **values):
    """A fresh x dict with every X_KEYS key (None when not given). Unknown keys raise TypeError."""
    unknown = sorted(k for k in values if k not in X_KEYS)
    if unknown:
        raise TypeError("make_x() got unexpected key(s): " + ", ".join(unknown))
    x = {k: None for k in X_KEYS}
    x.update(values)
    x["point"] = point
    return x


def emitter(extra):
    """emit(action, summary) appending (action, summary) to the list extra (rg_store.commit extra, D-2b-12).
    Only the derived actions of rg_events.DERIVED_ACTIONS and string summaries are kept (cut to SUMMARY_MAX)."""
    def emit(action, summary=None):
        if action not in rg_events.DERIVED_ACTIONS:
            return
        if not isinstance(summary, str):
            summary = action
        extra.append((action, summary[:rg_events.SUMMARY_MAX]))
    return emit


def _switch_on(switches, key):
    if key is None or not isinstance(switches, dict):
        return True
    return switches.get(key) is not False


def _deep_copy(v):
    """Deep copy of a JSON-shaped value (state values are JSON)."""
    return json.loads(json.dumps(v))


def _snapshot(state, keys):
    return {k: _deep_copy(state[k]) if k in state else _MISSING for k in keys}


def _restore(state, snap):
    for k, v in snap.items():
        if v is _MISSING:
            state.pop(k, None)
        else:
            state[k] = v


def _module(name):
    """Lazy import of one feature module (static import statements only: no dynamic import calls)."""
    if name == "rg_chain":
        import rg_chain
        return rg_chain
    if name == "rg_cache":
        import rg_cache
        return rg_cache
    if name == "rg_tokens":
        import rg_tokens
        return rg_tokens
    if name == "rg_compact":
        import rg_compact
        return rg_compact
    if name == "rg_notify":
        import rg_notify
        return rg_notify
    if name == "rg_freeze":
        import rg_freeze
        return rg_freeze
    if name == "rg_claims":
        import rg_claims
        return rg_claims
    if name == "rg_wt":
        import rg_wt
        return rg_wt
    if name == "rg_registry":
        import rg_registry
        return rg_registry
    raise ImportError(name)


def _run_one(module, point, state, x):
    """(emits, out_lines) of one feature call; raises what the feature raises."""
    mod = _module(module)
    fn = getattr(mod, "on_" + point, None)
    if fn is None:
        return [], []
    emits, lines = [], []
    fx = dict(x)
    fx["emit"] = emitter(emits)
    fx["out"] = lines if isinstance(x.get("out"), list) else None
    fn(state, fx)
    return emits, lines


def run(point, state, x):
    """Run every feature registered at point on state (in place). Returns the error codes, [] when all succeeded."""
    errors = []
    try:
        if point not in POINTS or not isinstance(state, dict) or not isinstance(x, dict):
            return errors
        switches = x.get("switches")
        emit = x.get("emit")
        out = x.get("out")
        for _name, module, points, switch, owned in FEATURES:
            if point not in points or not _switch_on(switches, switch):
                continue
            snap = _snapshot(state, owned)
            try:
                emits, lines = _run_one(module, point, state, x)
            except Exception as e:  # feature isolation: undo its state changes, drop its emits and output
                _restore(state, snap)
                errors.append(type(e).__name__)
                continue
            if callable(emit):
                for action, summary in emits:
                    emit(action, summary)
            if isinstance(out, list):
                out.extend(s for s in lines if isinstance(s, (str, tuple)))
    except Exception as e:  # the runner itself failed: remaining features skipped, the base record goes on
        errors.append(type(e).__name__)
    return errors


def _decision(r):
    """(decision, rule) of one decide_<point> result; anything but ("deny"|"ask", rule string) is (None, None)."""
    if not isinstance(r, tuple) or len(r) != 2:
        return None, None
    d, rule = r
    if d not in DECISIONS or not isinstance(rule, str) or not rule:
        return None, None
    return d, rule


def decide(point, x):
    """Combined decision of the features registered at point (stateless). Never raises (see the module docstring)."""
    try:
        res = {"decision": None, "rule": None, "feature": None, "errors": []}
        if point not in DECIDE_POINTS or not isinstance(x, dict):
            return res
        switches = x.get("switches")
        for name, module, points, switch, _owned in FEATURES:
            if point not in points or not _switch_on(switches, switch):
                continue
            try:
                mod = _module(module)
            except ImportError:
                res["errors"].append("ImportError")
                continue
            except Exception as e:  # a module that fails while loading is isolated like a failing call
                res["errors"].append(type(e).__name__)
                continue
            fn = getattr(mod, "decide_" + point, None)
            if not callable(fn):
                continue
            try:
                d, rule = _decision(fn(x))
            except Exception as e:  # feature isolation: this feature counts as no decision
                res["errors"].append(type(e).__name__)
                continue
            if _RANK[d] > _RANK[res["decision"]]:
                res["decision"], res["rule"], res["feature"] = d, rule, name
            if d == "deny":
                break
        return res
    except Exception:
        return {"decision": None, "rule": None, "feature": None, "errors": ["DecideError"]}
