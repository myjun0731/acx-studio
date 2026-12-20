"""runguard recorder entry point: `record.py post | fail | session | pre | start | compact | stopfail` (design 2.7, 2.16;
2b design 2.4(c); Phase 3 design 2.3). Fail-open, observation only.

post / fail  (PostToolUse / PostToolUseFailure): one rg_store.commit per event. stdout is always empty and no
             decision field is ever written (AC-007-3). The event line keeps a masked summary of at most
             record.summaryMaxChars characters; raw tool_input, tool_response and error text are never stored.
session      (SessionStart): run lifecycle through rg_store.commit when the act directory is owned, then only the
             fixed T_SESSION_* templates as hookSpecificOutput.additionalContext (no output when none applies).
             On source "startup" with an owned act directory and RUNGUARD_REGISTRY not off, <act>/registry.json is
             compared with the enabled and installed plugins (rg_inventory, rg_registry; Phase 3 design 2.5): at most
             six T_SESSION_REGISTRY_* lines after the other lines, names and versions only, nothing written.
pre / start  (PreToolUse Agent|Task|Workflow / SubagentStart): one event line + the rg_feat features of that point
             inside the same commit. stdout is always empty.
compact      (PreCompact): one event line + the compact feature. stdout carries the feature's plain text lines only
             when the session state existed and was readable before the commit (otherwise empty).
stopfail     (StopFailure): one StopFailure event line (summary "stopfail <code>") and state stopFailure.counts/last in
             one commit. Only the error code (STOPFAILURE_ERRORS, anything else "unknown") and the lengths of
             error_details and last_assistant_message are kept, never their text (AC-039-3). A missing or non-string
             error records nothing. RUNGUARD_STOPFAIL=off turns it off. stdout is always empty.
Every event line is built by rg_events.build (v 2, promptId from the hook input's prompt_id when valid). Feature
failures are isolated by rg_feat.run: one "<ts> record <ExceptionName>" line each, the base record is kept.

RUNGUARD=off is read before any runguard module is imported and makes every mode a no-op. Nothing is written unless
the act directory (<root>/<RUNGUARD_DIR or .act>) carries the runguard marker; the hook never creates it. A missing
session_id writes nothing but one NoSessionId line in hook-errors.log (ADR-011). Any internal exception becomes one
"<ts> record <ExceptionName>" line in hook-errors.log and exit 0.
"""
import hashlib
import json
import ntpath
import os
import posixpath
import re
import sys
import time

HOOK = "record"
MODES = ("post", "fail", "session", "pre", "start", "compact", "stopfail")
EVENT_BY_MODE = {"post": "PostToolUse", "fail": "PostToolUseFailure", "session": "SessionStart",
                 "pre": "PreToolUse", "start": "SubagentStart", "compact": "PreCompact", "stopfail": "StopFailure"}
FEATURE_MODES = ("pre", "start", "compact")
COMPACT_TRIGGERS = ("manual", "auto")
COMPACT_MAX_LINES = 60          # PreCompact stdout bound (REQ-014), also enforced by rg_compact.render
COMPACT_MAX_CHARS = 10000
AGENT_TOOLS = ("Agent", "Task")
SHELL_TOOLS = ("Bash", "PowerShell")
EDIT_TOOLS = ("Edit", "Write", "MultiEdit", "NotebookEdit")
SOURCES = ("startup", "resume", "clear")
# StopFailure hook input "error" values (CLI 2.1.331, Phase 3 analysis 2.5); any other string is counted as "unknown".
STOPFAILURE_ERRORS = ("authentication_failed", "oauth_org_not_allowed", "account_on_hold", "verification_required",
                      "billing_error", "rate_limit", "overloaded", "invalid_request", "model_not_found", "server_error",
                      "unknown", "max_output_tokens", "cloud_credential_error")
OPEN_STATUSES = ("running", "blocked")
ZERO12 = "000000000000"
MAX_FINGERPRINTS = 200          # progress.recentFingerprints (design 2.4.4)
MAX_SIG_SEQS = 8                # seqs kept per error signature
MAX_SIGNATURES = 50             # signatures kept per scope
_SLUG_RE = re.compile(r"\.sdlc[\\/]([a-z0-9][a-z0-9-]{0,63})[\\/]")
_AGENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")  # same character set as breaker.py and rg_breaker.py
_NAME_RE = re.compile(r"^[A-Za-z0-9_.:/@-]{1,128}$")
_HEX40_RE = re.compile(r"^[0-9a-f]{40}$")
_REF_RE = re.compile(r"^refs/[A-Za-z0-9._/-]{1,200}$")
_PHASE_ALIASES = {"implement": "implementation"}

_ctx = {"act": None}            # act directory once known, for the top-level error log line


# ---------------------------------------------------------------- small helpers

def _now():
    t = time.time()
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + ".%03dZ" % int((t % 1) * 1000)


def _switched_off(env):
    v = env.get("RUNGUARD")
    return isinstance(v, str) and v.strip().lower() == "off"


def _dict(v):
    return v if isinstance(v, dict) else {}


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _sha12(text):
    return hashlib.sha1(text.encode("utf-8", "surrogatepass")).hexdigest()[:12]


def _dir_slot(act, root):
    """The act directory as shown in templates: root-relative with '/' (validated again by rg_core.render)."""
    try:
        rel = os.path.relpath(act, root).replace("\\", "/")
    except ValueError:
        rel = ".act"
    return rel


def _rel_path(path, root):
    """Root-relative path, lexical only (no file access); "<external>" outside root."""
    win = bool(re.match(r"^[A-Za-z]:", path) or "\\" in path or re.match(r"^[A-Za-z]:", root or "") or
               "\\" in (root or ""))
    mod = ntpath if win else posixpath
    if not root:
        return "<external>" if mod.isabs(path) else mod.normpath(path).replace("\\", "/")
    full = mod.normcase(mod.normpath(mod.join(root, path)))
    base = mod.normcase(mod.normpath(root))
    prefix = base if base.endswith(mod.sep) else base + mod.sep
    if full == base:
        return "."
    if not full.startswith(prefix):
        return "<external>"
    return full[len(prefix):].replace("\\", "/")


def _strings(obj, depth=0):
    """String values of a JSON-shaped object (bounded depth), for the sdlc slug scan."""
    if depth > 4:
        return
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            for s in _strings(v, depth + 1):
                yield s
    elif isinstance(obj, list):
        for v in obj[:100]:
            for s in _strings(v, depth + 1):
                yield s


def _sdlc_slug(tool_input):
    for s in _strings(tool_input):
        m = _SLUG_RE.search(s[:8192])
        if m:
            return m.group(1)
    return None


def _structured(resp):
    if isinstance(resp, dict):
        return resp
    if isinstance(resp, str):
        try:
            d = json.loads(resp)
        except ValueError:
            return None
        return d if isinstance(d, dict) else None
    return None


def _workflow_phase(resp, caps, phases):
    """run.phase from a structured Workflow result; None when the response carries no phase (or is a receipt)."""
    if caps.get("WORKFLOW_RESPONSE_STRUCTURED") is not True:
        return None
    d = _structured(resp)
    if d is None:
        return None
    ph = d.get("phase")
    if isinstance(ph, str):
        ph = _PHASE_ALIASES.get(ph, ph)
        return ph if ph in phases else "unknown"
    if "status" in d and "test" in d:
        return "deliver"
    return None


def _warn_stderr(text):
    try:
        sys.stderr.write(text + "\n")
        sys.stderr.flush()
    except (OSError, ValueError):
        pass


def _marker_version(act):
    """schemaVersion of <act>/runguard.json for the unknown_version warning (None when unreadable)."""
    try:
        with open(os.path.join(act, "runguard.json"), "rb") as f:
            v = json.loads(f.read(65536).decode("utf-8-sig")).get("schemaVersion")
        return v if _is_int(v) else None
    except (OSError, ValueError, AttributeError):
        return None


def _read_small(path, limit=4096):
    """Text of a regular, non-link file (at most limit bytes, stripped); None otherwise."""
    st = os.lstat(path)
    if not os.path.isfile(path) or os.path.islink(path) or st.st_size > limit:
        return None
    with open(path, "rb") as f:
        return f.read(limit).decode("ascii").strip()


def _git_head(root):
    """Commit sha (40 hex) of <root>/.git/HEAD, or None (design 2.4(c), R-13). Only a real .git directory is read (a
    worktree .git file gives None); a symbolic ref must match ^refs/[A-Za-z0-9._/-]{1,200}$ without "..", stay inside
    <root>/.git and name a loose ref file holding 40 hex. Never raises."""
    try:
        if not isinstance(root, str) or not root:
            return None
        git = os.path.join(root, ".git")
        if os.path.islink(git) or not os.path.isdir(git):
            return None
        head = _read_small(os.path.join(git, "HEAD"))
        if head is None:
            return None
        if _HEX40_RE.match(head):
            return head
        if not head.startswith("ref:"):
            return None
        ref = head[4:].strip()
        if not _REF_RE.match(ref) or ".." in ref or "//" in ref:
            return None
        base = os.path.realpath(git)
        path = os.path.realpath(os.path.join(git, *ref.split("/")))
        if os.path.commonpath([base, path]) != base or path == base:
            return None
        sha = _read_small(path)
        return sha if sha is not None and _HEX40_RE.match(sha) else None
    except (OSError, ValueError, UnicodeDecodeError):
        return None


# ---------------------------------------------------------------- state updates (inside the session lock)

def _new_agent(state, caps):
    cb = state.get("circuitBreaker") if isinstance(state.get("circuitBreaker"), dict) else {}
    start = cb.get("turnStartSeq") if caps.get("TURN_BOUNDARY") != "chain" else 0
    return {"updatedAt": None, "turnStartSeq": start if _is_int(start) else 0, "lastStopSeq": 0,
            "retryCount": 0, "consecutiveBlocks": 0, "noProgressCount": 0, "errorSignatures": {},
            "lastVector": ZERO12,
            "signals": {k: None for k in ("testsPass", "buildOk", "lintOk", "unresolvedHigh", "checkRefs",
                                          "checkSkills")},
            "signalsSeq": {}}


def _agent_scope(state, agent_id, caps, max_agents, now):
    cb = state.setdefault("circuitBreaker", {})
    agents = cb.get("agents")
    if not isinstance(agents, dict):
        agents = cb["agents"] = {}
    scope = agents.get(agent_id)
    if not isinstance(scope, dict):
        scope = agents[agent_id] = _new_agent(state, caps)
    scope["updatedAt"] = now
    for k, v in (("errorSignatures", {}), ("signals", {}), ("signalsSeq", {})):
        if not isinstance(scope.get(k), dict):
            scope[k] = v
    limit = max_agents if _is_int(max_agents) and max_agents > 0 else 50
    if len(agents) > limit:
        order = sorted((str(_dict(v).get("updatedAt") or ""), k) for k, v in agents.items() if k != agent_id)
        for _, k in order[:len(agents) - limit]:
            del agents[k]
    return scope


def _add_signature(sigs, sig, seq):
    seqs = sigs.get(sig)
    seqs = [s for s in seqs if _is_int(s)] if isinstance(seqs, list) else []
    seqs.append(seq)
    sigs[sig] = seqs[-MAX_SIG_SEQS:]
    if len(sigs) > MAX_SIGNATURES:
        order = sorted((max(v) if isinstance(v, list) and v else 0, k) for k, v in sigs.items())
        for _, k in order[:len(sigs) - MAX_SIGNATURES]:
            del sigs[k]


def _sanitize_unit(unit):
    """Unit text fields come from tool input/response; keep only identifier-shaped values (R5: no free text)."""
    for k in ("name", "model", "runId", "taskId"):
        v = unit.get(k)
        if v is not None and not (isinstance(v, str) and _NAME_RE.fullmatch(v)):
            if k == "name":
                unit[k] = unit.get("kind") if unit.get("kind") in ("agent", "workflow") else "unit"
            elif k == "model":
                unit[k] = None
            else:
                del unit[k]
    if not (isinstance(unit.get("unitId"), str) and _NAME_RE.fullmatch(unit["unitId"])):
        unit["unitId"] = None
    if "agentId" in unit and not (isinstance(unit["agentId"], str) and _AGENT_ID_RE.fullmatch(unit["agentId"])):
        unit["agentId"] = None
    return unit


def _upsert_unit(state, unit, max_units):
    if not isinstance(unit, dict):
        return
    unit = _sanitize_unit(unit)
    if not unit.get("unitId"):
        return
    units = state.get("units")
    units = units if isinstance(units, list) else []
    units = [u for u in units if not (isinstance(u, dict) and u.get("unitId") == unit["unitId"])]
    units.append(unit)
    limit = max_units if _is_int(max_units) and max_units > 0 else 200
    state["units"] = units[-limit:]


def _apply_edit(state, fp):
    prog = state.get("progress")
    if not isinstance(prog, dict):
        prog = state["progress"] = {"editDigest": ZERO12, "editCount": 0, "recentFingerprints": []}
    recent = prog.get("recentFingerprints")
    recent = recent if isinstance(recent, list) else []
    if fp in recent:
        return
    digest = prog.get("editDigest") if isinstance(prog.get("editDigest"), str) else ZERO12
    prog["editCount"] = (prog.get("editCount") if _is_int(prog.get("editCount")) else 0) + 1
    prog["editDigest"] = _sha12(digest + fp)
    recent.append(fp)
    prog["recentFingerprints"] = recent[-MAX_FINGERPRINTS:]


def _tool_mutator(m, rg_signals, caps, cfg, root, now, phases):
    """mutate(state, seq) for post / fail (design 2.7 table, ADR-010 seq stamps)."""
    tool, ti, hook_input = m["tool"], m["tool_input"], m["hook_input"]
    post, agent_id = m["post"], m["agent_id"]
    resp = hook_input.get("tool_response") if post else None
    payload = resp if post else m["error"]
    max_agents = _dict(cfg.get("breaker")).get("maxAgents")

    def mutate(state, seq):
        run = state.get("run") if isinstance(state.get("run"), dict) else {}
        slug = _sdlc_slug(ti)
        if slug:
            run["sdlcSlug"] = slug
        signals = {}
        if tool in AGENT_TOOLS or tool == "Workflow":
            unit = rg_signals.unit_from_agent(ti, resp, hook_input, state.get("units"), caps, post, now)
            _upsert_unit(state, unit, _dict(cfg.get("record")).get("maxUnits"))
            if tool == "Workflow":
                if post:
                    ph = _workflow_phase(resp, caps, phases)
                    if ph is not None:
                        run["phase"] = ph
                signals = rg_signals.extract(tool, m["event"], ti, payload, cfg, caps)
        elif tool in SHELL_TOOLS:
            signals = rg_signals.extract(tool, m["event"], ti, payload, cfg, caps)
        elif tool in EDIT_TOOLS and post:  # a failed edit changes nothing, so it is not progress
            fp = rg_signals.edit_fingerprint(tool, ti, root)
            if fp is not None:
                _apply_edit(state, fp)

        scope = None
        if agent_id is not None and (signals or m["sig"] is not None):
            scope = _agent_scope(state, agent_id, caps, max_agents, now)
        if signals:
            rg_signals.apply_signals(state, signals, seq, scope)
        if m["sig"] is not None:
            cb = state.setdefault("circuitBreaker", {})
            if not isinstance(cb.get("errorSignatures"), dict):
                cb["errorSignatures"] = {}
            _add_signature(cb["errorSignatures"], m["sig"], seq)
            if scope is not None:
                _add_signature(scope["errorSignatures"], m["sig"], seq)
        _features(m.get("point"), state, seq, m.get("x"), m.get("errors"))
        return state

    return mutate


def _features(point, state, seq, x, errors):
    """rg_feat.run inside the commit; its error codes are collected for logging after the commit."""
    if point is None or not isinstance(x, dict):
        return
    import rg_feat
    x["seq"] = seq
    codes = rg_feat.run(point, state, x)
    if isinstance(errors, list):
        errors.extend(codes)


def _log_feature_errors(rg_log, act, errors, now):
    for code in errors or ():
        rg_log.error(act, HOOK, code, now)


# ---------------------------------------------------------------- modes

def _load(env):
    """Import the runguard modules (inside the caller's try) and return them."""
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import rg_caps
    import rg_core
    import rg_log
    return rg_caps, rg_core, rg_log


def _owned_setup(rg_core, rg_log, hook_input, env, now):
    """(root, act, act state, cfg). Config warnings are logged here when the act directory is owned."""
    root = rg_core.project_root(hook_input, env, os.getcwd())
    act, _warn = rg_core.resolve_act_dir(root, env)
    state = rg_core.act_state(act)
    if state == "owned":
        _ctx["act"] = act
        cfg, keys, sha = rg_core.load_config(act, env, rg_core.home_dir(env))
        _ctx["untrusted"] = sum(1 for k in keys if isinstance(k, str) and k.startswith("untrusted."))
        if keys:
            rg_log.config_warn(act, HOOK, keys, sha, now)
    else:
        cfg, _keys, _sha = rg_core.load_config(None)
    return root, act, state, cfg


def _hook_cwd(rg_core, hook_input):
    """The hook input's cwd for x["cwd"] (design 2.3(m)): rg_core.valid_path_str (a non-empty string of at most 4,096
    characters without NUL), else None."""
    v = hook_input.get("cwd") if isinstance(hook_input, dict) else None
    return rg_core.valid_path_str(v)


def _session_id(rg_core, hook_input):
    sid = rg_core.get_typed(hook_input, "session_id", str)
    return sid if sid else None


def _run_tool(mode, raw, env):
    rg_caps, rg_core, rg_log = _load(env)
    now = _now()
    hook_input = rg_core.parse_stdin(raw) or {}
    root, act, astate, cfg = _owned_setup(rg_core, rg_log, hook_input, env, now)
    if astate == "unknown_version":
        _warn_stderr(rg_core.render("T_SESSION_VERSION", {"n": _marker_version(act)}))
        return
    if astate != "owned":
        return
    sid = _session_id(rg_core, hook_input)
    if sid is None:
        rg_log.notice(act, HOOK, "NoSessionId", now)
        return

    import rg_events
    import rg_mask
    import rg_signals
    import rg_store
    caps = rg_caps.as_dict()
    event_name = EVENT_BY_MODE[mode]
    prompt_id = rg_events.prompt_id(hook_input)
    post = mode == "post"
    tool = rg_core.get_typed(hook_input, "tool_name", str)
    ti = rg_core.get_typed(hook_input, "tool_input", dict) or {}
    error = rg_core.get_typed(hook_input, "error", str) if not post else None
    agent_id = rg_core.get_typed(hook_input, "agent_id", str)
    agent_id = agent_id if agent_id and _AGENT_ID_RE.fullmatch(agent_id) else None
    unit_id = rg_core.get_typed(hook_input, "tool_use_id", str)
    unit_id = unit_id if unit_id and _NAME_RE.fullmatch(unit_id) else None
    rec = _dict(cfg.get("record"))
    n, smode = rec.get("summaryMaxChars", 200), rec.get("summaryMode", "masked")

    kind, summary = None, ""
    if tool in AGENT_TOOLS:
        kind, summary = "agent", rg_mask.summarize(rg_core.get_typed(ti, "description", str) or "", n, smode)
    elif tool == "Workflow":
        kind = "workflow"
        ph = _workflow_phase(hook_input.get("tool_response"), caps, rg_core.PHASES) if post else None
        summary = "workflow" + (" " + ph if ph else "")
    elif tool in SHELL_TOOLS:
        kind, summary = "shell", rg_mask.summarize(rg_core.get_typed(ti, "command", str) or "", n, smode)
    elif tool in EDIT_TOOLS:
        path = rg_core.get_typed(ti, "notebook_path" if tool == "NotebookEdit" else "file_path", str)
        kind = "edit"
        summary = ("path " + _sha12(_rel_path(path, root))) if path else ""
    sig = None
    if not post:
        sig = rg_mask.signature(tool or "", rg_core.get_typed(ti, "command", str), error or "")

    event = rg_events.build(event_name, sid, agent_id, tool, now, prompt_id, unitId=unit_id, ok=post,
                            summary=summary[:200], sig=sig, kind=kind, action=None)
    import rg_feat
    extra, errors = [], []
    resp = hook_input.get("tool_response") if post else None
    x = rg_feat.make_x(mode, now=now, cfg=cfg, caps=caps, switches=rg_core.switches(env), tool=tool,
                       toolUseId=unit_id, agentId=agent_id, promptId=prompt_id,
                       response=resp if isinstance(resp, dict) else None, emit=rg_feat.emitter(extra))
    x["cwd"], x["root"] = _hook_cwd(rg_core, hook_input), root   # 2c keys, set after make_x (design 2.3(m), D-2c-10)
    m = {"tool": tool, "tool_input": ti, "hook_input": hook_input, "post": post, "agent_id": agent_id,
         "error": error, "sig": sig, "event": event_name, "point": mode, "x": x, "errors": errors}
    mutate = _tool_mutator(m, rg_signals, caps, cfg, root, now, rg_core.PHASES)
    ctx = {"event": event_name, "source": None, "session_id": sid, "pid": os.getpid(), "hook": HOOK}
    res = rg_store.commit(act, cfg, ctx, event, mutate, now, extra)
    _log_feature_errors(rg_log, act, errors, now)
    if isinstance(res, dict) and res.get("reason") == "UnknownVersion":
        prev = rg_store.read_state(act, sid)
        ver = prev.get("schemaVersion") if isinstance(prev, dict) else None
        _warn_stderr(rg_core.render("T_SESSION_VERSION", {"n": ver}))


def _feature_event(mode, rg_core, hook_input):
    """(tool, kind, unit_id, summary) of the base pre / start / compact event: fixed words and identifiers only."""
    if mode == "pre":
        tool = rg_core.get_typed(hook_input, "tool_name", str)
        tool = tool if tool and _NAME_RE.fullmatch(tool) else None
        unit_id = rg_core.get_typed(hook_input, "tool_use_id", str)
        unit_id = unit_id if unit_id and _NAME_RE.fullmatch(unit_id) else None
        kind = "agent" if tool in AGENT_TOOLS else ("workflow" if tool == "Workflow" else None)
        return tool, kind, unit_id, "pre " + tool if tool else "pre"
    if mode == "start":
        atype = rg_core.get_typed(hook_input, "agent_type", str)
        atype = atype if atype and _NAME_RE.fullmatch(atype) else None
        return None, "agent", None, "start " + atype if atype else "start"
    trigger = rg_core.get_typed(hook_input, "trigger", str)
    return None, None, None, "compact " + trigger if trigger in COMPACT_TRIGGERS else "compact"


def _run_feature(mode, raw, env):
    """pre / start / compact: base event + rg_feat features of the point in one commit (design 2.4(c))."""
    rg_caps, rg_core, rg_log = _load(env)
    now = _now()
    hook_input = rg_core.parse_stdin(raw) or {}
    root, act, astate, cfg = _owned_setup(rg_core, rg_log, hook_input, env, now)
    if astate == "unknown_version":
        _warn_stderr(rg_core.render("T_SESSION_VERSION", {"n": _marker_version(act)}))
        return
    if astate != "owned":
        return
    sid = _session_id(rg_core, hook_input)
    if sid is None:
        rg_log.notice(act, HOOK, "NoSessionId", now)
        return

    import rg_events
    import rg_feat
    import rg_runs
    import rg_store
    caps = rg_caps.as_dict()
    event_name = EVENT_BY_MODE[mode]
    prompt_id = rg_events.prompt_id(hook_input)
    agent_id = rg_core.get_typed(hook_input, "agent_id", str)
    agent_id = agent_id if agent_id and _AGENT_ID_RE.fullmatch(agent_id) else None
    tool, kind, unit_id, summary = _feature_event(mode, rg_core, hook_input)
    event = rg_events.build(event_name, sid, agent_id, tool, now, prompt_id, unitId=unit_id, ok=None,
                            summary=summary, sig=None, kind=kind, action=None)

    extra, errors, out = [], [], ([] if mode == "compact" else None)
    values = {"now": now, "cfg": cfg, "caps": caps, "switches": rg_core.switches(env), "tool": tool,
              "toolUseId": unit_id, "agentId": agent_id, "promptId": prompt_id, "emit": rg_feat.emitter(extra),
              "out": out}
    if mode == "pre":
        ti = rg_core.get_typed(hook_input, "tool_input", dict) or {}
        stype = rg_core.get_typed(ti, "subagent_type", str)
        values["subagentType"] = stype if stype and _NAME_RE.fullmatch(stype) else None
        values["promptText"] = rg_core.get_typed(ti, "prompt", str)   # hashing only, never stored
        values["head"] = _git_head(root) if tool in AGENT_TOOLS else None
    elif mode == "start":
        atype = rg_core.get_typed(hook_input, "agent_type", str)
        values["agentType"] = atype if atype and _NAME_RE.fullmatch(atype) else None
    x = rg_feat.make_x(mode, **values)
    x["cwd"], x["root"] = _hook_cwd(rg_core, hook_input), root   # 2c keys, set after make_x (design 2.3(m), D-2c-10)

    healthy = False
    if mode == "compact":   # stdout only from a state that existed and was readable before this commit
        prev = rg_store.read_state(act, sid)
        try:
            healthy = isinstance(prev, dict) and isinstance(rg_runs.migrate(prev), dict)
        except ValueError:
            healthy = False

    def mutate(state, seq):
        _features(mode, state, seq, x, errors)
        return state

    ctx = {"event": event_name, "source": None, "session_id": sid, "pid": os.getpid(), "hook": HOOK}
    res = rg_store.commit(act, cfg, ctx, event, mutate, now, extra)
    _log_feature_errors(rg_log, act, errors, now)
    if isinstance(res, dict) and res.get("reason") == "UnknownVersion":
        cur = rg_store.read_state(act, sid)
        ver = cur.get("schemaVersion") if isinstance(cur, dict) else None
        _warn_stderr(rg_core.render("T_SESSION_VERSION", {"n": ver}))
        return
    if mode != "compact" or not healthy or not out or not isinstance(res, dict) or res.get("seq") is None:
        return
    lines, size = [], 0
    for line in out[:COMPACT_MAX_LINES]:
        line = line.replace("\r", " ").replace("\n", " ")
        if size + len(line) + 1 > COMPACT_MAX_CHARS:
            break
        lines.append(line)
        size += len(line) + 1
    if lines:
        sys.stdout.write("\n".join(lines) + "\n")
        sys.stdout.flush()


def _freeze_enforced(raw):
    """True when the freeze paths also pass the semantic check (rg_scope.freeze_paths, D-2c-18) that the edit hook
    and the gate apply. A structurally valid but semantically invalid freeze.json (absolute path, drive letter, ".."
    escape, ".") turns freeze off there, so the session notice must not claim it is active. Never raises."""
    try:
        import rg_scope
        return rg_scope.freeze_paths(raw, False) is not None
    except Exception:
        return False


def _run_session(raw, env):
    rg_caps, rg_core, rg_log = _load(env)
    now = _now()
    hook_input = rg_core.parse_stdin(raw) or {}
    caps = rg_caps.as_dict()
    root, act, astate, cfg = _owned_setup(rg_core, rg_log, hook_input, env, now)
    lines = {}

    _act_any, dir_warn = rg_core.resolve_act_dir(root, env)
    if dir_warn == rg_core.W_DIR_INVALID:
        lines["T_SESSION_DIR_INVALID"] = rg_core.render("T_SESSION_DIR_INVALID", {})

    if astate == "foreign":
        lines["T_SESSION_FOREIGN"] = rg_core.render("T_SESSION_FOREIGN", {"dir": _dir_slot(act, root)})
    elif astate == "unknown_version":
        lines["T_SESSION_VERSION"] = rg_core.render("T_SESSION_VERSION", {"n": _marker_version(act)})
    elif astate == "owned":
        sid = _session_id(rg_core, hook_input)
        if sid is None:
            rg_log.notice(act, HOOK, "NoSessionId", now)
        else:
            _session_commit(rg_core, rg_log, act, root, cfg, hook_input, sid, now, lines)
        slot = _dir_slot(act, root)
        if slot != rg_core.ACT_DEFAULT:
            lines["T_SESSION_ACTDIR"] = rg_core.render("T_SESSION_ACTDIR", {"dir": slot})
        if _ctx.get("untrusted"):
            lines["T_SESSION_UNTRUSTED"] = rg_core.render("T_SESSION_UNTRUSTED", {"n": _ctx["untrusted"]})
        requested = rg_core.switches(env).get("breaker") or _dict(cfg.get("breaker")).get("mode", "observe")
        if rg_core.effective_mode("Stop", requested, caps) == "block":
            lines["T_SESSION_BLOCKMODE"] = rg_core.render("T_SESSION_BLOCKMODE", {})
        if rg_core.switches(env).get("freeze", True):   # D-2c-17: only a freeze.json the hooks actually enforce
            freeze = rg_core.read_freeze(act)
            if isinstance(freeze, dict) and isinstance(freeze.get("raw"), list) and _freeze_enforced(freeze["raw"]):
                lines["T_SESSION_FREEZE"] = rg_core.render("T_SESSION_FREEZE", {"n": len(freeze["raw"])})
        _session_registry(rg_core, rg_log, act, root, env, hook_input, now, lines)

    plugin_root = env.get("CLAUDE_PLUGIN_ROOT") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if not os.path.isfile(os.path.join(plugin_root, "hooks", "gate.py")):
        lines["T_SESSION_GATE_MISSING"] = rg_core.render("T_SESSION_GATE_MISSING", {})

    order = ("T_SESSION_DIR_INVALID", "T_SESSION_ACTDIR", "T_SESSION_RESUME", "T_SESSION_MIGRATED", "T_SESSION_WOULDBLOCK", "T_SESSION_ERRORS", "T_SESSION_FREEZE",
             "T_SESSION_FOREIGN", "T_SESSION_VERSION",
             "T_SESSION_GITIGNORE", "T_SESSION_UNTRUSTED", "T_SESSION_BLOCKMODE", "T_SESSION_GATE_MISSING",
             "T_SESSION_REGISTRY")
    text = "\n".join(lines[k] for k in order if lines.get(k))
    if text:
        out = {"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": text}}
        sys.stdout.write(json.dumps(out) + "\n")
        sys.stdout.flush()


def _config_dir(rg_core, env):
    """Claude's config folder: CLAUDE_CONFIG_DIR (a leading ~ is the home directory), else <home>/.claude; None when
    neither can be formed. Same rule as core session_check.config_dir(), re-implemented here (no import)."""
    v = env.get("CLAUDE_CONFIG_DIR") if env is not None else None
    home = rg_core.home_dir(env)
    if isinstance(v, str) and v and "\x00" not in v:
        if v == "~" or v.startswith("~/") or v.startswith("~\\"):
            return home + v[1:] if home else None
        return v
    return os.path.join(home, ".claude") if home else None


def _registry_line(rg_core, rg_mask, t):
    """One rendered and masked line of a rg_registry result tuple ("" when the tuple has an unknown shape). A line
    the masker changes is rendered again with ident "?" (D-3-02); the masker runs once more on the result."""
    if not isinstance(t, tuple) or not t:
        return ""
    if t[0] == "more" and len(t) == 2:
        return rg_mask.mask(rg_core.render("T_SESSION_REGISTRY_MORE", {"n": t[1]}))
    if len(t) != 5:
        return ""
    verdict, name, mkt, want, have = t
    ident = name + "@" + mkt if isinstance(name, str) and isinstance(mkt, str) else name
    if verdict == "version":
        tpl, slots = "T_SESSION_REGISTRY_VERSION", {"ident": ident, "ver": want, "ver2": have}
    else:
        tpl, slots = "T_SESSION_REGISTRY_ITEM", {"verdict": verdict, "ident": ident}
    line = rg_core.render(tpl, slots)
    if rg_mask.mask(line) != line:
        slots["ident"] = None
        line = rg_core.render(tpl, slots)
    return rg_mask.mask(line)


def _session_registry(rg_core, rg_log, act, root, env, hook_input, now, lines):
    """Expected plugin registry diff (Phase 3 design 2.5): only for source "startup" with RUNGUARD_REGISTRY not off
    (the caller already checked the owned act directory). Any failure is one "Registry<ExceptionName>" log line and no
    registry line; the other session lines are kept (AC-054-1). Reads only; writes nothing else."""
    try:
        source = rg_core.get_typed(hook_input, "source", str)
        # Only a real startup (or a CLI that sends no source) runs the diff; resume, clear, compact and any other
        # source skip it. Unlike the core session check, an unknown source is not mapped to "startup" here.
        if (source is not None and source != "startup") or not rg_core.switches(env).get("registry", True):
            return
        data = rg_core.read_act_file(act, "registry.json")
        if data is None:
            return
        try:
            doc = json.loads(data.decode("utf-8-sig"))
        except ValueError:
            return
        import rg_feat
        import rg_inventory
        import rg_mask
        cdir = _config_dir(rg_core, env)
        inventory = {"enabled": rg_inventory.enabled_plugins(cdir, root),
                     "installed": rg_inventory.installed_versions(cdir)}
        out = []
        x = rg_feat.make_x("session", now=now, switches=rg_core.switches(env), root=root, act=act, out=out,
                           registry=doc, inventory=inventory)
        for code in rg_feat.run("session", {}, x):
            rg_log.error(act, HOOK, "Registry" + code, now)
        text = [ln for ln in (_registry_line(rg_core, rg_mask, t) for t in out) if ln]
        if text:
            lines["T_SESSION_REGISTRY"] = "\n".join(text)
    except Exception as e:  # fail-open: one log line, no registry line, the other session lines go on
        lines.pop("T_SESSION_REGISTRY", None)
        rg_log.error(act, HOOK, "Registry" + type(e).__name__, now)


GITIGNORE_MAX = 262144


def _gitignored(root, dir_slot):
    """<root>/.gitignore has a plain line naming the act directory (or its first part): ".act", ".act/", "/.act/",
    ".act/*" and so on. Patterns with wildcards elsewhere are not evaluated (the hint is then still shown)."""
    try:
        with open(os.path.join(root, ".gitignore"), "rb") as f:
            text = f.read(GITIGNORE_MAX).decode("utf-8", "replace")
    except (OSError, ValueError):
        return False
    want = {dir_slot.strip("/"), dir_slot.split("/")[0]}
    for ln in text.splitlines():
        ln = ln.strip()
        if not ln or ln.startswith(("#", "!")):
            continue
        for suffix in ("/**", "/*"):
            if ln.endswith(suffix):
                ln = ln[:-len(suffix)]
        if ln.strip("/") in want:
            return True
    return False


def _act_meta(rg_core, rg_log, act, root, cfg, dir_slot, now, seed=None):
    """Act-wide SessionStart bookkeeping in <act>/meta.json (V039): {"count": hook errors since the previous
    SessionStart of any session, "hint": the .gitignore hint was never shown for this act directory}. None when the
    document cannot be updated (the caller then keeps the per-session values).
    seed: this session's state meta. While meta.json lacks a value (first SessionStart after an upgrade from the
    per-session bookkeeping), the session's errorsLogOffset / gitignoreHintShown stand in for it, so errors and the
    hint already reported in this session are not reported again."""
    import rg_store
    seed = seed if isinstance(seed, dict) else {}

    def mutate(doc):
        d = dict(doc)
        off = d.get("errorsLogOffset")
        if not _is_int(off):
            off = seed.get("errorsLogOffset")
        count, size = rg_log.errors_since(act, off if _is_int(off) else 0)
        shown = d.get("gitignoreHintShown")
        if shown is None:
            shown = seed.get("gitignoreHintShown")
        hint = shown is not True
        d.update({"v": 1, "errorsLogOffset": size, "gitignoreHintShown": True})
        return d, {"count": count, "hint": hint}

    lock_ms = rg_core.get_typed(cfg.get("store") if isinstance(cfg, dict) else None, "lockTimeoutMs", int) or 3000
    try:
        res = rg_store.update_doc(act, "meta.json", mutate, now, timeout_ms=lock_ms)
    except Exception:
        return None
    out = res.get("result") if isinstance(res, dict) and res.get("ok") is True else None
    return out if isinstance(out, dict) else None


def _session_commit(rg_core, rg_log, act, root, cfg, hook_input, sid, now, lines):
    """SessionStart run lifecycle + resume / errors / gitignore lines, computed under the session lock."""
    import rg_store
    source = rg_core.get_typed(hook_input, "source", str)
    source = source if source in SOURCES else "startup"
    prev = rg_store.read_state(act, sid)
    prev_run = _dict(prev.get("run")) if isinstance(prev, dict) else {}
    prev_id = prev_run.get("id") if isinstance(prev_run.get("id"), str) else None
    dir_slot = _dir_slot(act, root)
    found = {}
    shared = _act_meta(rg_core, rg_log, act, root, cfg, dir_slot, now,
                       prev.get("meta") if isinstance(prev, dict) else None)

    def mutate(state, seq):
        run = _dict(state.get("run"))
        meta = state.get("meta")
        meta = meta if isinstance(meta, dict) else state.setdefault("meta", {})
        if source == "resume" and prev_id is not None and run.get("id") == prev_id and \
                run.get("status") in OPEN_STATUSES:
            cb = _dict(state.get("circuitBreaker"))
            found["T_SESSION_RESUME"] = rg_core.render("T_SESSION_RESUME", {
                "id12": run.get("id"), "status": run.get("status"), "phase": run.get("phase"),
                "n": cb.get("retryCount"), "max": _dict(cfg.get("breaker")).get("maxRetries")})
        blocked = _dict(state.get("counters")).get("wouldBlock")
        if source == "resume" and _is_int(blocked) and blocked > 0:
            found["T_SESSION_WOULDBLOCK"] = rg_core.render("T_SESSION_WOULDBLOCK", {"n": blocked})
        offset = meta.get("errorsLogOffset")
        count, size = rg_log.errors_since(act, offset if _is_int(offset) else 0)
        hint = meta.get("gitignoreHintShown") is not True
        if shared is not None:          # act-wide values (V039); the session copy is kept for older readers
            count, hint = shared["count"], shared["hint"]
        if count >= 1:
            found["T_SESSION_ERRORS"] = rg_core.render("T_SESSION_ERRORS", {"n": count, "dir": dir_slot})
        meta["errorsLogOffset"] = size
        if hint and not _gitignored(root, dir_slot):
            found["T_SESSION_GITIGNORE"] = rg_core.render("T_SESSION_GITIGNORE", {"dir": dir_slot})
        meta["gitignoreHintShown"] = True
        return state

    import rg_events
    event = rg_events.build("SessionStart", sid, None, None, now, rg_events.prompt_id(hook_input), unitId=None,
                            ok=None, summary="session " + source, sig=None, kind=None, action=None)
    ctx = {"event": "SessionStart", "source": source, "session_id": sid, "pid": os.getpid(), "hook": HOOK}
    res = rg_store.commit(act, cfg, ctx, event, mutate, now)
    if isinstance(res, dict) and res.get("reason") == "UnknownVersion":
        cur = rg_store.read_state(act, sid)
        ver = cur.get("schemaVersion") if isinstance(cur, dict) else None
        lines["T_SESSION_VERSION"] = rg_core.render("T_SESSION_VERSION", {"n": ver})
        return
    if isinstance(res, dict) and res.get("migratedFrom") == 1:
        found["T_SESSION_MIGRATED"] = rg_core.render("T_SESSION_MIGRATED", {})
    lines.update(found)


def _run_stopfail(raw, env):
    """StopFailure: error code + text lengths only (Phase 3 design 2.3, D-3-20). circuitBreaker and counters are not
    touched (AC-039-6); nothing is written for a missing or non-string error (AC-039-4) or an unowned act directory."""
    rg_caps, rg_core, rg_log = _load(env)
    if rg_core.switches(env).get("stopfail") is False:
        return
    now = _now()
    hook_input = rg_core.parse_stdin(raw)
    if hook_input is None:
        return
    root, act, astate, cfg = _owned_setup(rg_core, rg_log, hook_input, env, now)
    if astate != "owned":
        return
    err = hook_input.get("error")
    if not isinstance(err, str):
        return
    sid = _session_id(rg_core, hook_input)
    if sid is None:
        rg_log.notice(act, HOOK, "NoSessionId", now)
        return
    code = err if err in STOPFAILURE_ERRORS else "unknown"
    details, message = hook_input.get("error_details"), hook_input.get("last_assistant_message")
    dlen = len(details) if isinstance(details, str) else None    # the text itself is never kept (R17)
    mlen = len(message) if isinstance(message, str) else None

    import rg_events
    import rg_store
    event = rg_events.build("StopFailure", sid, None, None, now, rg_events.prompt_id(hook_input), unitId=None,
                            ok=None, summary="stopfail " + code, sig=None, kind=None, action=None)

    def mutate(state, seq):
        sf = state.get("stopFailure")
        if not isinstance(sf, dict):
            sf = state["stopFailure"] = {}
        counts = sf.get("counts")
        if not isinstance(counts, dict):
            counts = sf["counts"] = {}
        for k in [k for k in counts if k not in STOPFAILURE_ERRORS or not _is_int(counts[k]) or counts[k] < 0]:
            del counts[k]
        counts[code] = counts.get(code, 0) + 1
        sf["last"] = {"code": code, "detailsLen": dlen, "messageLen": mlen, "at": now}
        return state

    ctx = {"event": "StopFailure", "source": None, "session_id": sid, "pid": os.getpid(), "hook": HOOK}
    rg_store.commit(act, cfg, ctx, event, mutate, now)


def main():
    try:
        try:
            sys.stdout.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
        env = os.environ
        if _switched_off(env):
            return 0
        mode = sys.argv[1] if len(sys.argv) > 1 else ""
        if mode not in MODES:
            return 0
        raw = sys.stdin.buffer.read()
        if mode == "session":
            _run_session(raw, env)
        elif mode == "stopfail":
            _run_stopfail(raw, env)
        elif mode in FEATURE_MODES:
            _run_feature(mode, raw, env)
        else:
            _run_tool(mode, raw, env)
    except BaseException as e:  # fail-open: one log line, no output, exit 0
        try:
            import rg_log
            rg_log.error(_ctx["act"], HOOK, type(e).__name__, _now())
        except BaseException:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
