"""Circuit breaker decisions (design 2.8, ADR-003, ADR-008, ADR-010). Pure: no file, clock, env or stdin access.

criteria_status(signals, required)                        -> "met" | "unmet" | "unknown"
begin_turn(scope, start_seq, digest)                      -> new scope with counters reset for a new turn
decide(event, hook_input, state, cfg_breaker, caps, mode, seq, now) -> (action, new state, block slots | None)
mark_prompt(state, seq)                                   -> new state with circuitBreaker.lastPromptSeq = seq
reset_on_prompt(state, caps, seq, now)                    -> ("reset", state) | ("mark", state)

mode is the effective mode from rg_core.effective_mode ("observe" | "block"); the requested mode is
cfg_breaker["mode"] and only decides between "demoted" and "would_block". decide never renders text: block slots are
{"id12", "ids", "n", "max"} and breaker.py renders T_BREAKER_BLOCK. Inputs are never modified. Time arrives as `now`
and the event sequence number as `seq`. Imports no other rg_* module.
"""
import re

SIGNAL_IDS = ("testsPass", "buildOk", "lintOk", "unresolvedHigh", "checkRefs", "checkSkills", "uiTestsPass")
# Signals that appear only once observed (D-2d-06, same as rg_runs.OPTIONAL_SIGNALS): a missing key is unobserved.
OPTIONAL_SIGNALS = ("uiTestsPass",)
ZERO12 = "000000000000"
SIG_SEQ_KEEP = 8
REASONS = ("sameError", "noProgress", "maxRetries", "cycle")

# Same values as rg_core.DEFAULTS["breaker"] (design 2.5); used only when cfg_breaker lacks a key.
_CFG_FALLBACK = {"mode": "observe", "maxRetries": 3, "sameErrorThreshold": 3, "noProgressCycles": 2,
                 "maxConsecutiveBlocks": 5, "requiredSignals": ["testsPass"], "maxAgents": 50}
_COUNTERS = ("retryCount", "noProgressCount", "consecutiveBlocks")
_AGENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")


# ---------------------------------------------------------------- helpers

def _copy(obj):
    """Deep copy of JSON-shaped data."""
    if isinstance(obj, dict):
        return {k: _copy(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_copy(v) for v in obj]
    return obj


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _int(v, default=0):
    return v if _is_int(v) else default


def _cfg(cfg, key):
    v = cfg.get(key) if isinstance(cfg, dict) else None
    fb = _CFG_FALLBACK[key]
    if isinstance(fb, int):
        return v if _is_int(v) and v >= 1 else fb
    if isinstance(fb, list):
        if isinstance(v, (list, tuple)):
            return [s for s in v if isinstance(s, str) and s in SIGNAL_IDS]
        return list(fb)
    return v if isinstance(v, str) else fb


def _dict(parent, key):
    """parent[key] as a dict, created when missing or of the wrong type."""
    v = parent.get(key)
    if not isinstance(v, dict):
        v = {}
        parent[key] = v
    return v


def _passes(key, value):
    if key == "unresolvedHigh":
        return _is_int(value) and value == 0
    return value is True


def _turn_boundary(caps):
    tb = caps.get("TURN_BOUNDARY") if isinstance(caps, dict) else None
    return "chain" if tb == "chain" else "prompt"


def _prune_signatures(sigs, start_seq):
    """Keep only seqs > start_seq (last SIG_SEQ_KEEP each); drop empty entries."""
    out = {}
    if not isinstance(sigs, dict):
        return out
    for k, seqs in sigs.items():
        if not isinstance(k, str) or not isinstance(seqs, list):
            continue
        kept = [s for s in seqs if _is_int(s) and s > start_seq][-SIG_SEQ_KEEP:]
        if kept:
            out[k] = kept
    return out


def _agent_id(hook_input):
    v = hook_input.get("agent_id") if isinstance(hook_input, dict) else None
    return v if isinstance(v, str) and _AGENT_ID_RE.match(v) else None


def _new_agent(cb, digest, tb, now):
    """Agent scope created at its first SubagentStop: turnStartSeq = run value (prompt) or 0 (chain),
    lastVector = current editDigest (design 2.8)."""
    start = _int(cb.get("turnStartSeq")) if tb == "prompt" else 0
    return {"updatedAt": now, "turnStartSeq": start, "lastStopSeq": 0, "retryCount": 0, "consecutiveBlocks": 0,
            "noProgressCount": 0, "errorSignatures": {}, "lastVector": digest,
            "signals": {k: None for k in SIGNAL_IDS if k not in OPTIONAL_SIGNALS}, "signalsSeq": {}}


def _trim_agents(agents, keep_id, max_agents):
    """At most max_agents entries; the least recently updated ones go first (keep_id is never removed)."""
    if len(agents) <= max_agents:
        return
    order = sorted((k for k in agents if k != keep_id),
                   key=lambda k: (agents[k].get("updatedAt") if isinstance(agents[k], dict)
                                  and isinstance(agents[k].get("updatedAt"), str) else "", k))
    for k in order:
        if len(agents) <= max_agents:
            break
        del agents[k]


# ---------------------------------------------------------------- public

def criteria_status(signals, required):
    """Judge fresh signals only. unmet: any valued signal fails (bool must be True, unresolvedHigh must be 0).
    met: not unmet and, with required signals, every required one has a value; without required signals (agent
    scope) at least one valued signal. Anything else is unknown (never a false completed, ADR-003)."""
    sig = signals if isinstance(signals, dict) else {}
    valued = {k: v for k, v in sig.items() if k in SIGNAL_IDS and v is not None}
    if any(not _passes(k, v) for k, v in valued.items()):
        return "unmet"
    req = [k for k in (required or []) if isinstance(k, str) and k in SIGNAL_IDS] \
        if isinstance(required, (list, tuple)) else []
    if req:
        return "met" if all(k in valued for k in req) else "unknown"
    return "met" if valued else "unknown"


def begin_turn(scope, start_seq, digest):
    """New scope for a turn starting at start_seq: retry/noProgress/consecutiveBlocks 0, turnStartSeq = start_seq,
    error signature seqs <= start_seq removed. digest None keeps lastVector (chain boundary)."""
    out = _copy(scope) if isinstance(scope, dict) else {}
    start = _int(start_seq)
    for k in _COUNTERS:
        out[k] = 0
    out["turnStartSeq"] = start
    if digest is not None:
        out["lastVector"] = digest
    out["errorSignatures"] = _prune_signatures(out.get("errorSignatures"), start)
    return out


def mark_prompt(state, seq):
    """Chain boundary: only circuitBreaker.lastPromptSeq changes."""
    out = _copy(state) if isinstance(state, dict) else {}
    _dict(out, "circuitBreaker")["lastPromptSeq"] = _int(seq)
    return out


def reset_on_prompt(state, caps, seq, now):
    """UserPromptSubmit. TURN_BOUNDARY "chain" -> ("mark", mark_prompt(state, seq)). Otherwise ("reset", state with
    begin_turn(start_seq=seq, digest=editDigest) on the run and every agent scope, escalation null and a blocked or
    escalated run back to running)."""
    if _turn_boundary(caps) == "chain":
        return ("mark", mark_prompt(state, seq))
    out = _copy(state) if isinstance(state, dict) else {}
    s = _int(seq)
    progress = out.get("progress") if isinstance(out.get("progress"), dict) else {}
    digest = progress.get("editDigest") if isinstance(progress.get("editDigest"), str) else ZERO12
    cb = begin_turn(_dict(out, "circuitBreaker"), s, digest)
    cb["lastPromptSeq"] = s
    agents = cb.get("agents")
    if isinstance(agents, dict):
        cb["agents"] = {k: (begin_turn(a, s, digest) if isinstance(a, dict) else a) for k, a in agents.items()}
    out["circuitBreaker"] = cb
    out["escalation"] = None
    run = _dict(out, "run")
    if run.get("status") in ("blocked", "escalated"):
        run["status"] = "running"
    if isinstance(now, str):
        run["updatedAt"] = now
    return ("reset", out)


def decide(event, hook_input, state, cfg_breaker, caps, mode, seq, now):
    """One Stop / SubagentStop judgement (design 2.8). Returns (action, new state, block slots | None).

    action: background | cap | met | unknown | stale | escalate | block | would_block | demoted.
    Block slots are returned only for "block" (mode == "block").
    """
    st = _copy(state) if isinstance(state, dict) else {}
    hi = hook_input if isinstance(hook_input, dict) else {}
    s = _int(seq)
    tb = _turn_boundary(caps)
    cb = _dict(st, "circuitBreaker")
    run = _dict(st, "run")
    progress = st.get("progress") if isinstance(st.get("progress"), dict) else {}
    digest = progress.get("editDigest") if isinstance(progress.get("editDigest"), str) else ZERO12
    if isinstance(now, str):
        run["updatedAt"] = now

    agent_id = _agent_id(hi) if event == "SubagentStop" else None
    run_scope = agent_id is None
    if run_scope:
        scope = cb
    else:
        agents = _dict(cb, "agents")
        scope = agents.get(agent_id)
        if not isinstance(scope, dict):
            scope = _new_agent(cb, digest, tb, now)
        if isinstance(now, str):
            scope["updatedAt"] = now
        agents[agent_id] = scope
        _trim_agents(agents, agent_id, _cfg(cfg_breaker, "maxAgents"))

    def put(new_scope):
        # begin_turn returns a copy; store it back in place of the old scope object.
        if run_scope:
            st["circuitBreaker"] = new_scope
        else:
            st["circuitBreaker"]["agents"][agent_id] = new_scope
        return new_scope

    stop_hook_active = hi.get("stop_hook_active") is True
    if tb == "chain" and not stop_hook_active:
        start = max(_int(scope.get("lastStopSeq")), _int(cb.get("lastPromptSeq")))
        scope = put(begin_turn(scope, start, None))
    scope["lastStopSeq"] = s

    bg = hi.get("background_tasks")
    if isinstance(bg, list) and len(bg) > 0:
        return ("background", st, None)
    if not stop_hook_active:
        scope["consecutiveBlocks"] = 0
    elif _int(scope.get("consecutiveBlocks")) >= _cfg(cfg_breaker, "maxConsecutiveBlocks"):
        return ("cap", st, None)

    if run_scope:
        signals = st.get("exitCriteria") if isinstance(st.get("exitCriteria"), dict) else {}
        stamps = st.get("exitCriteriaSeq") if isinstance(st.get("exitCriteriaSeq"), dict) else {}
    else:
        signals = scope.get("signals") if isinstance(scope.get("signals"), dict) else {}
        stamps = scope.get("signalsSeq") if isinstance(scope.get("signalsSeq"), dict) else {}
    turn_start = _int(scope.get("turnStartSeq"))
    fresh = {k: v for k, v in signals.items()
             if k in SIGNAL_IDS and v is not None and _int(stamps.get(k)) > turn_start}
    c = criteria_status(fresh, _cfg(cfg_breaker, "requiredSignals") if run_scope else [])

    if c == "met":
        scope["retryCount"] = 0
        scope["noProgressCount"] = 0
        scope["lastVector"] = digest
        if run_scope:
            run["status"] = "completed"
        return ("met", st, None)
    if c == "unknown":
        stale = len(fresh) == 0 and any(k in SIGNAL_IDS and v is not None for k, v in signals.items())
        return ("stale" if stale else "unknown", st, None)

    # unmet: one cycle
    scope["retryCount"] = _int(scope.get("retryCount")) + 1
    last_vector = scope.get("lastVector") if isinstance(scope.get("lastVector"), str) else ZERO12
    scope["noProgressCount"] = _int(scope.get("noProgressCount")) + 1 if digest == last_vector else 0
    scope["lastVector"] = digest
    sigs = scope.get("errorSignatures") if isinstance(scope.get("errorSignatures"), dict) else {}
    same = max([len([x for x in seqs if _is_int(x) and x > turn_start])
                for seqs in sigs.values() if isinstance(seqs, list)] or [0])
    reason = None
    if same >= _cfg(cfg_breaker, "sameErrorThreshold"):
        reason = "sameError"
    elif scope["noProgressCount"] >= _cfg(cfg_breaker, "noProgressCycles"):
        reason = "noProgress"
    elif scope["retryCount"] >= _cfg(cfg_breaker, "maxRetries"):
        reason = "maxRetries"
    if reason:
        st["escalation"] = {"reason": reason, "at": now, "scope": "run" if run_scope else "agent",
                            "agentId": agent_id}
        if run_scope:
            run["status"] = "escalated"
        return ("escalate", st, None)

    if mode == "block":
        scope["consecutiveBlocks"] = _int(scope.get("consecutiveBlocks")) + 1
        if run_scope:
            run["status"] = "blocked"
        failed = [k for k in SIGNAL_IDS if k in fresh and not _passes(k, fresh[k])]
        rid = run.get("id") if isinstance(run.get("id"), str) else ""
        return ("block", st, {"id12": rid, "ids": failed, "n": scope["retryCount"],
                              "max": _cfg(cfg_breaker, "maxRetries")})
    return ("demoted" if _cfg(cfg_breaker, "mode") == "block" else "would_block", st, None)
