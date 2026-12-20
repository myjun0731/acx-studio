"""Run state model: session key, run lifecycle, schema migration, retention plans.

Pure module: no file, clock, environment or stdin access. Time arrives as the `now`
argument (ISO 8601 string) and the process id inside `ctx`. Imports no other rg_* module.
Contract: design 2.16 (rg_runs), lifecycle table 2.4.3, state shape 2.4.4; state v2 (act-prd-phase2b D-2b-07).
"""

import datetime
import hashlib

SCHEMA_VERSION = 2
WRITER = "runguard 2.1.0"  # meta.writer, stamped by rg_store.commit on every commit (D-2b-07)
OWNER = "runguard"
ZERO12 = "000000000000"
SIGNAL_IDS = ("testsPass", "buildOk", "lintOk", "unresolvedHigh", "checkRefs", "checkSkills", "uiTestsPass")
# Signals that appear only once observed (D-2d-06): not pre-filled with null in new runs or agent scopes.
OPTIONAL_SIGNALS = ("uiTestsPass",)
RUN_STATUSES = ("running", "blocked", "partial", "completed", "escalated")
OPEN_LOOP_STATES = ("running", "launched")
OPEN_STATUSES = ("running", "blocked")
NEW_RUN_SOURCES = ("startup", "clear")
SESSION_STALE_HOURS = 24

# Breaker values copied into a new run's state. Same defaults as design 2.5; the hooks
# re-read the effective config on every decision, so these are a record, not a source.
_CB_DEFAULTS = {
    "mode": "observe",
    "maxRetries": 3,
    "sameErrorThreshold": 3,
    "noProgressCycles": 2,
    "maxConsecutiveBlocks": 5,
    "requiredSignals": ["testsPass"],
}



def _copy(obj):
    """Deep copy of JSON-shaped data (dict/list containers); other values are shared as-is."""
    if isinstance(obj, dict):
        return {k: _copy(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_copy(v) for v in obj]
    return obj


def _sha1(text):
    return hashlib.sha1(text.encode("utf-8", "surrogatepass")).hexdigest()


def session_key(session_id):
    """sha1(session_id)[:16] for a non-empty str, otherwise None (no shared key, ADR-011)."""
    if not isinstance(session_id, str) or session_id == "":
        return None
    return _sha1(session_id)[:16]


def _signals():
    return {k: None for k in SIGNAL_IDS if k not in OPTIONAL_SIGNALS}


def _run_id(session_id, created_at, pid):
    return _sha1(f"{session_id}{created_at}{pid}")[:12]


def _new_state(ctx, now, meta=None):
    sid = ctx.get("session_id") if isinstance(ctx, dict) else None
    sid = sid if isinstance(sid, str) else ""
    pid = ctx.get("pid") if isinstance(ctx, dict) else None
    rid = _run_id(sid, now, pid if isinstance(pid, int) and not isinstance(pid, bool) else 0)
    cb = _copy(_CB_DEFAULTS)
    cb.update({
        "turnStartSeq": 0, "lastStopSeq": 0, "lastPromptSeq": 0,
        "retryCount": 0, "errorSignatures": {}, "consecutiveBlocks": 0, "noProgressCount": 0,
        "lastVector": ZERO12, "agents": {},
    })
    old = meta if isinstance(meta, dict) else {}
    last_seq = old.get("lastSeq")
    offset = old.get("errorsLogOffset")
    return {
        "schemaVersion": SCHEMA_VERSION,
        "owner": OWNER,
        "run": {"id": rid, "createdAt": now, "updatedAt": now, "sessionId": sid,
                "status": "running", "phase": "unknown", "sdlcSlug": None},
        "circuitBreaker": cb,
        "exitCriteria": _signals(),
        "exitCriteriaSeq": {},
        "progress": {"editDigest": ZERO12, "editCount": 0, "recentFingerprints": []},
        "units": [],
        "escalation": None,
        "meta": {
            # seq is session-monotonic: a new run in the same session keeps counting.
            "lastSeq": last_seq if _is_int(last_seq) and last_seq >= 0 else 0,
            "eventsFile": f"runs/{rid}/events.jsonl",
            "gitignoreHintShown": old.get("gitignoreHintShown") is True,
            "errorsLogOffset": offset if _is_int(offset) and offset >= 0 else 0,
        },
    }


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _valid_run(state):
    if not isinstance(state, dict):
        return False
    run = state.get("run")
    return isinstance(run, dict) and isinstance(run.get("id"), str) and run.get("status") in RUN_STATUSES


def _close_open_run(state, now):
    """Close a running/blocked run as partial: running and launched units become failed/abandoned."""
    run = state["run"]
    run["status"] = "partial"
    run["updatedAt"] = now
    state["escalation"] = None
    abandoned = []
    units = state.get("units")
    for u in units if isinstance(units, list) else []:
        if isinstance(u, dict) and u.get("loopState") in OPEN_LOOP_STATES:
            u["loopState"] = "failed"
            u["exitReason"] = "abandoned"
            u["endedAt"] = now
            abandoned.append(u.get("unitId"))
    return abandoned


def _summary(state, abandoned):
    """Closed-run summary: identity, final status and the units closed as failed/abandoned."""
    run = state["run"]
    return {"id": run.get("id"), "status": run.get("status"), "phase": run.get("phase"),
            "createdAt": run.get("createdAt"), "updatedAt": run.get("updatedAt"),
            "abandonedUnits": len(abandoned), "abandonedUnitIds": abandoned}


def ensure_run(state, ctx, now, keep_units):
    """Apply the 2.4.3 run lifecycle to one session's state. Returns (new_state, closed_summary | None).

    The input is never modified. A new run starts with turnStartSeq = lastStopSeq = lastPromptSeq = 0,
    lastVector/editDigest = 000000000000 and all signals null; meta.lastSeq carries over so seq stays
    unique within the session. closed_summary describes the previous run when it was replaced.
    """
    ctx = ctx if isinstance(ctx, dict) else {}
    event = ctx.get("event")
    source = ctx.get("source")
    if event == "SessionStart" and source not in ("startup", "clear", "resume"):
        source = "startup"  # missing or unknown source is treated as startup (2.6)

    if not _valid_run(state):
        meta = state.get("meta") if isinstance(state, dict) else None
        return _new_state(ctx, now, meta), None

    cur = _copy(state)
    if event == "SessionStart" and source in NEW_RUN_SOURCES:
        abandoned = []
        if cur["run"]["status"] in OPEN_STATUSES:
            abandoned = _close_open_run(cur, now)
        closed = _summary(cur, abandoned)
        return _new_state(ctx, now, cur.get("meta")), closed

    # resume and every other event keep the current run.
    cur["run"]["updatedAt"] = now
    units = cur.get("units")
    if isinstance(units, list) and _is_int(keep_units) and keep_units >= 0 and len(units) > keep_units:
        cur["units"] = units[len(units) - keep_units:] if keep_units else []
    return cur, None


def _fill(target, defaults):
    """Recursively add keys missing from target (dicts only); existing values win."""
    for k, v in defaults.items():
        if k not in target:
            target[k] = _copy(v)
        elif isinstance(target[k], dict) and isinstance(v, dict):
            _fill(target[k], v)


_UNIT_DEFAULTS = {"depth": None, "parentId": None, "model": None, "tokensLastRequest": None,
                  "endedAt": None, "exitReason": None}
_AGENT_DEFAULTS = {"turnStartSeq": 0, "lastStopSeq": 0, "retryCount": 0, "consecutiveBlocks": 0,
                   "noProgressCount": 0, "errorSignatures": {}, "lastVector": ZERO12,
                   "signals": {k: None for k in SIGNAL_IDS if k not in OPTIONAL_SIGNALS}, "signalsSeq": {}}


def migrate(state):
    """Return a current-version (v2) copy of state, chaining v0 -> v1 -> v2.

    v0 (schemaVersion 0 or absent) gains the v1 fields with defaults. v1 -> v2 only sets schemaVersion 2: every
    v2 field is optional and is created by the feature that first writes it (D-2b-07). Keys this version does not
    know are kept. schemaVersion > SCHEMA_VERSION (or not an integer) raises ValueError("unsupported"); a non-dict
    raises ValueError("invalid"). The input is never modified.
    """
    if not isinstance(state, dict):
        raise ValueError("invalid")
    ver = state.get("schemaVersion", 0)
    if not _is_int(ver) or ver > SCHEMA_VERSION or ver < 0:
        raise ValueError("unsupported")
    out = _copy(state)
    if ver == SCHEMA_VERSION:
        return out
    if ver < 1:
        _migrate_0_1(out)
    # v1 -> v2: schemaVersion only.
    out["schemaVersion"] = SCHEMA_VERSION
    return out


def _migrate_0_1(out):
    """v0 -> v1 in place on a copy: fills the v1 fields with defaults and sets schemaVersion 1."""
    # v0 -> v1: ADR-010 seq stamps, ADR-008 turn markers, ADR-011 run.sessionId, meta bookkeeping.
    cb = {**_copy(_CB_DEFAULTS), "turnStartSeq": 0, "lastStopSeq": 0, "lastPromptSeq": 0,
          "retryCount": 0, "errorSignatures": {}, "consecutiveBlocks": 0, "noProgressCount": 0,
          "lastVector": ZERO12, "agents": {}}
    defaults = {
        "owner": OWNER,
        "circuitBreaker": cb,
        "exitCriteria": _signals(),
        "exitCriteriaSeq": {},
        "progress": {"editDigest": ZERO12, "editCount": 0, "recentFingerprints": []},
        "units": [],
        "escalation": None,
        "meta": {"lastSeq": 0, "gitignoreHintShown": False, "errorsLogOffset": 0},
    }
    _fill(out, defaults)
    run = out.get("run")
    if isinstance(run, dict):
        _fill(run, {"sessionId": "", "phase": "unknown", "sdlcSlug": None})
        if isinstance(run.get("id"), str) and isinstance(out.get("meta"), dict):
            out["meta"].setdefault("eventsFile", f"runs/{run['id']}/events.jsonl")
    if isinstance(out.get("units"), list):
        for u in out["units"]:
            if isinstance(u, dict):
                _fill(u, _UNIT_DEFAULTS)
    agents = out["circuitBreaker"].get("agents") if isinstance(out.get("circuitBreaker"), dict) else None
    if isinstance(agents, dict):
        for a in agents.values():
            if isinstance(a, dict):
                _fill(a, _AGENT_DEFAULTS)
    out["schemaVersion"] = 1


def should_rotate(size, max_bytes):
    """True when events.jsonl is larger than record.eventsMaxBytes (rotate before append)."""
    if not _is_int(size) or not _is_int(max_bytes):
        return False
    return size > max_bytes


def plan_run_retention(runs, keep):
    """Run directories to delete: everything beyond the newest `keep` by createdAt, oldest first.

    runs = [(directory, createdAt)]. keep is clamped to >= 1 so the newest run always survives.
    """
    k = keep if _is_int(keep) else 1
    k = max(1, k)
    items = [(str(c) if c is not None else "", str(d)) for d, c in (runs or [])
             if isinstance(d, str) and d]
    items.sort(reverse=True)  # newest first; directory name breaks ties deterministically
    old = items[k:]
    old.reverse()
    return [d for _, d in old]


def _parse_iso(text):
    if not isinstance(text, str) or not text:
        return None
    t = text.strip()
    if t.endswith(("Z", "z")):
        t = t[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(t)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    return dt


def plan_session_retention(sessions, keep, own, now, stale_hours=SESSION_STALE_HOURS):
    """Session keys to delete (DR-34). sessions = [(sk, run.updatedAt)].

    The own session is never deleted and not counted. Among the others, the newest `keep` are
    kept; the rest are deleted only when updatedAt is older than stale_hours before now.
    Entries whose updatedAt cannot be parsed are never deleted (activity unknown).
    """
    now_dt = _parse_iso(now)
    if now_dt is None:
        return []
    k = max(0, keep) if _is_int(keep) else 0
    hours = stale_hours if isinstance(stale_hours, (int, float)) and not isinstance(stale_hours, bool) \
        else SESSION_STALE_HOURS
    cutoff = now_dt - datetime.timedelta(hours=hours)
    known = []
    for sk, upd in sessions or []:
        if not isinstance(sk, str) or not sk or sk == own:
            continue
        dt = _parse_iso(upd)
        if dt is not None:
            known.append((dt, sk))
    known.sort(reverse=True)  # newest first
    beyond = known[k:]
    beyond.reverse()  # oldest first
    return [sk for dt, sk in beyond if dt < cutoff]
