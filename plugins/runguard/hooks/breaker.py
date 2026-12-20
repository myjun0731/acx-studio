"""runguard circuit breaker entry point: `breaker.py stop | subagent | prompt` (design 2.8, 2.16). Fail-open.

stop / subagent (Stop / SubagentStop): stdout is empty, or {"decision":"block","reason": T_BREAKER_BLOCK} when the
  effective mode is block and rg_breaker.decide returns block slots. The reason is rendered here with rg_core.render
  from validated slots only; no tool output, prompt or assistant text reaches stdout or the event (R5).
  A "would_block" decision (observe mode) adds 1 to the run-scope state counters.wouldBlock; output is unchanged.
prompt (UserPromptSubmit): stdout is always empty. A prompt starting with "<task-notification>" is not a turn
  boundary: only a Breaker event with action "notify" is recorded (P1-1), and the rg_feat "notify" features run inside
  that commit (the prompt text reaches them as x["noteText"] for parsing only). Other prompts commit
  rg_breaker.reset_on_prompt (action "reset", or "mark" for TURN_BOUNDARY "chain"). The prompt text is never stored.
No-op (no output, no write) when RUNGUARD=off, the effective breaker mode is off, or the act directory is not owned.
An owned act directory without session_id gets one NoSessionId log line and nothing else. Any internal error is
logged through rg_log.error and the hook exits 0 with empty stdout.
"""
import json
import os
import re
import sys
import time

HOOK = "breaker"
EVENTS = {"stop": "Stop", "subagent": "SubagentStop", "prompt": "UserPromptSubmit"}
NOTIFY_PREFIX = "<task-notification>"
REASONS = ("sameError", "noProgress", "maxRetries", "cycle")
AGENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
VERSION_WARNING = "[runguard] unsupported state schemaVersion; recording disabled."


def _switched_off(env):
    v = env.get("RUNGUARD")
    return isinstance(v, str) and v.strip().lower() == "off"


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _warn_version():
    try:
        sys.stderr.write(VERSION_WARNING + "\n")
        sys.stderr.flush()
    except Exception:
        pass


def _event(kind, session_id, agent_id, action, summary, now, prompt_id=None):
    """Breaker event (design 2.4.5, v2 via rg_events.build). kind = the hook event; summary is built from fixed words
    and integers; prompt_id is the validated hook input prompt_id or None."""
    import rg_events
    return rg_events.build("Breaker", session_id, agent_id, None, now, prompt_id, unitId=None, ok=None,
                           summary=summary, sig=None, kind=kind, action=action)


def _cycle_summary(kind, action, state, agent_id, cfg_b):
    cb = state.get("circuitBreaker") if isinstance(state, dict) else None
    scope = cb if isinstance(cb, dict) else {}
    if agent_id is not None and isinstance(scope.get("agents"), dict):
        scope = scope["agents"].get(agent_id) if isinstance(scope["agents"].get(agent_id), dict) else {}
    n = scope.get("retryCount")
    n = n if isinstance(n, int) and not isinstance(n, bool) else 0
    mx = cfg_b.get("maxRetries")
    mx = mx if isinstance(mx, int) and not isinstance(mx, bool) else 0
    out = "%s %s retry=%d/%d" % (kind, action, n, mx)
    esc = state.get("escalation") if isinstance(state, dict) else None
    if action == "escalate" and isinstance(esc, dict) and esc.get("reason") in REASONS:
        out += " reason=" + esc["reason"]
    return out


def _prev_reason(state):
    esc = state.get("escalation") if isinstance(state, dict) else None
    if isinstance(esc, dict) and esc.get("reason") in REASONS:
        return esc["reason"]
    return "none"


def _count_would_block(state):
    """Run-scope counters.wouldBlock += 1 (design D-2b-06, REQ-023). A new run starts without counters, so the count
    covers the current run only; SessionStart (resume) reports it as T_SESSION_WOULDBLOCK. Nothing else changes."""
    if not isinstance(state, dict):
        return
    counters = state.get("counters")
    if not isinstance(counters, dict):
        counters = state["counters"] = {}
    n = counters.get("wouldBlock")
    counters["wouldBlock"] = (n if isinstance(n, int) and not isinstance(n, bool) and n >= 0 else 0) + 1


def _run(arg, raw):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import rg_caps
    import rg_core
    import rg_log
    import rg_runs
    import rg_store
    import rg_breaker
    import rg_events

    kind = EVENTS.get(arg)
    if kind is None:
        return
    env = os.environ
    sw = rg_core.switches(env)
    if not sw.get("all"):
        return
    hook_input = rg_core.parse_stdin(raw)
    if hook_input is None:
        return
    root = rg_core.project_root(hook_input, env, os.getcwd())
    act, _w = rg_core.resolve_act_dir(root, env)
    state_kind = rg_core.act_state(act)
    if state_kind == "unknown_version":
        _warn_version()
        return
    if state_kind != "owned":
        return

    now = _now()
    holder = {}
    cfg, keys, sha = rg_core.load_config(act, env, rg_core.home_dir(env))
    cfg_b = dict(cfg.get("breaker") or {})
    requested = sw.get("breaker") or cfg_b.get("mode") or "observe"
    caps = rg_caps.as_dict()
    mode = rg_core.effective_mode(kind, requested, caps)
    if mode == "off":
        return
    session_id = rg_core.get_typed(hook_input, "session_id", str)
    if not session_id:
        rg_log.notice(act, HOOK, "NoSessionId", now)
        return
    if keys:
        rg_log.config_warn(act, HOOK, keys, sha, now)
    cfg_b["mode"] = requested

    agent_id = rg_core.get_typed(hook_input, "agent_id", str)
    if agent_id is not None and AGENT_ID_RE.match(agent_id) is None:
        agent_id = None
    prompt_id = rg_events.prompt_id(hook_input)
    ctx = {"event": kind, "source": None, "session_id": session_id, "pid": os.getpid(), "hook": HOOK}
    max_units = (cfg.get("record") or {}).get("maxUnits", 200)

    # rg_store.commit copies the event before mutate runs, so the recorded action comes from the same decision made
    # on the current state read without the lock; the locked decision decides the saved state and the output.
    pre = rg_store.read_state(act, session_id)
    if pre is not None:
        try:
            pre = rg_runs.migrate(pre)
        except ValueError as e:
            if str(e) == "unsupported":
                _warn_version()
                return
            pre = None
    pre, _closed = rg_runs.ensure_run(pre, ctx, now, max_units)
    pre_seq = pre["meta"]["lastSeq"] + 1

    if kind == "UserPromptSubmit":
        prompt = rg_core.get_typed(hook_input, "prompt", str) or ""
        if prompt.lstrip().startswith(NOTIFY_PREFIX):
            ev = _event(kind, session_id, agent_id, "notify", "%s notify" % kind, now, prompt_id)
            res = _commit_notify(rg_store, rg_core, rg_log, act, cfg, ctx, ev, now, env, caps, prompt, agent_id,
                                 prompt_id)
        else:
            action, _s = rg_breaker.reset_on_prompt(pre, caps, pre_seq, now)
            summary = "%s %s" % (kind, action)
            if action == "reset":
                summary += " prev=" + _prev_reason(pre)
            ev = _event(kind, session_id, agent_id, action, summary, now, prompt_id)
            res = rg_store.commit(act, cfg, ctx, ev,
                                  lambda s, seq: rg_breaker.reset_on_prompt(s, caps, seq, now)[1], now)
        if res.get("reason") == "UnknownVersion":
            _warn_version()
        return

    pre_action, pre_state, _slots = rg_breaker.decide(kind, hook_input, pre, cfg_b, caps, mode, pre_seq, now)
    summary = _cycle_summary(kind, pre_action, pre_state, agent_id if kind == "SubagentStop" else None, cfg_b)
    ev = _event(kind, session_id, agent_id, pre_action, summary, now, prompt_id)

    def mutate(s, seq):
        action, new_state, slots = rg_breaker.decide(kind, hook_input, s, cfg_b, caps, mode, seq, now)
        holder["action"], holder["slots"] = action, slots
        if action == "would_block":
            _count_would_block(new_state)
        return new_state

    res = rg_store.commit(act, cfg, ctx, ev, mutate, now)
    if res.get("reason") == "UnknownVersion":
        _warn_version()
        return
    if res.get("seq") is None:
        return  # lock timeout or failed replace: the state did not advance, so no block (fail-open)
    slots = holder.get("slots")
    if holder.get("action") != "block" or not isinstance(slots, dict):
        return
    reason = rg_core.render("T_BREAKER_BLOCK", slots)
    if not reason:
        return
    sys.stdout.write(json.dumps({"decision": "block", "reason": reason}) + "\n")
    sys.stdout.flush()


def _commit_notify(rg_store, rg_core, rg_log, act, cfg, ctx, ev, now, env, caps, prompt, agent_id, prompt_id):
    """The notify event commit with the rg_feat "notify" features in its mutate (design 2.4(c)). Feature failures
    are isolated by rg_feat.run and logged here, one line each; the notify event is kept."""
    import rg_feat
    extra, errors = [], []
    x = rg_feat.make_x("notify", now=now, cfg=cfg, caps=caps, switches=rg_core.switches(env), agentId=agent_id,
                       promptId=prompt_id, noteText=prompt, emit=rg_feat.emitter(extra))

    def mutate(s, seq):
        x["seq"] = seq
        errors.extend(rg_feat.run("notify", s, x))
        return s

    res = rg_store.commit(act, cfg, ctx, ev, mutate, now, extra)
    for code in errors:
        rg_log.error(act, HOOK, code, now)
    return res


def main():
    raw = None
    try:
        try:
            sys.stdout.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
        if _switched_off(os.environ):
            return 0
        arg = sys.argv[1] if len(sys.argv) > 1 else ""
        raw = sys.stdin.buffer.read()
        _run(arg, raw)
    except BaseException as e:
        try:
            import rg_core
            import rg_log
            hook_input = rg_core.parse_stdin(raw) if raw is not None else None
            root = rg_core.project_root(hook_input, os.environ, os.getcwd())
            act, _w = rg_core.resolve_act_dir(root, os.environ)
            if rg_core.act_state(act) == "owned":
                rg_log.error(act, HOOK, type(e).__name__, _now())
        except BaseException:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
