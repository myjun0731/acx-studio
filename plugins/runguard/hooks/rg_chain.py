"""Agent call chain: pending Pre items, SubagentStart links, cycle and depth observation (REQ-009, REQ-010).

Design 2.4(b), D-2b-02/03/10. Observation only: the module writes state.chain, copies link values onto units, sets
escalation {reason: "cycle"} and emits the derived actions "cycle" / "depth_warn"; it never writes output (stdout stays
empty) and never changes run.status.

  on_pre    PreToolUse Agent/Task -> chain.pending item kind "agent" (type = subagent_type, default general-purpose);
            Workflow -> kind "workflow" (never consumed by a Start). Expired items are dropped first, then the list is
            cut to the newest MAX_PENDING.
  on_start  SubagentStart -> pair() -> chain.agents link item. paired: parentId = the caller's link unitId, depth =
            caller depth + 1 (no caller: main session, depth 1). workflow: parentId = the Workflow toolUseId, depth =
            caller depth (0 for the main session) + 2. ambiguous / none: parentId and depth null. Then the ancestor
            walk (cycle) and the depth check (depth > chain.warnDepth -> depth_warn).
  on_post / on_fail
            Agent/Task: the link whose unitId is the toolUseId gives the unit agentId, parentId, depth, parentApprox,
            inputHash, sideEffects. Edit / shell tools with an agent_id: that agent's link sideEffects += 1 (D-2b-03).

Links also keep "caller" (agent_id of the calling subagent, null for the main session; the schema leaves link items
open). ancestors() walks caller to caller, but only through links whose approx is in LINK_APPROX, so an ambiguous or
unpaired link ends the walk (AC-010-2).

Pure module: no files, time, environment or stdin; everything arrives in x. Imports only the standard library
(case p2.hooks.skel.imports).
"""
import re

TTL_SEC = 120                        # chain.pending item lifetime (AC-009-4)
MAX_PENDING = 50                     # chain.pending bound, oldest dropped first
MAX_AGENTS = 100                     # chain.agents bound, oldest dropped first
MAX_WALK = 64                        # ancestors() steps
LINK_APPROX = ("paired", "workflow")  # links ancestors() follows (AC-010-2)

AGENT_TOOLS = ("Agent", "Task")
WORKFLOW_TOOL = "Workflow"
EDIT_TOOLS = ("Edit", "Write", "MultiEdit", "NotebookEdit")
SHELL_TOOLS = ("Bash", "PowerShell")
WORKFLOW_AGENT_TYPE = "workflow-subagent"
DEFAULT_AGENT_TYPE = "general-purpose"
WORKFLOW_TYPE = "workflow"
MAX_DEPTH = 64                       # chain.agents[].depth schema maximum

_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_NAME_RE = re.compile(r"^[A-Za-z0-9_.:/@-]{1,128}$")
_HEX16_RE = re.compile(r"^[0-9a-f]{16}$")
_TS_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?Z$")


# ---------------------------------------------------------------- small helpers

def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _id(v):
    return v if isinstance(v, str) and _ID_RE.fullmatch(v) else None


def _name(v):
    return v if isinstance(v, str) and _NAME_RE.fullmatch(v) else None


def _seconds(ts):
    """Seconds since 0001-01-01 of an ISO 8601 UTC timestamp ("...Z"), or None when it is not one."""
    if not isinstance(ts, str):
        return None
    m = _TS_RE.match(ts)
    if not m:
        return None
    y, mo, d, h, mi, s = (int(g) for g in m.groups()[:6])
    frac = m.group(7)
    if not (1 <= mo <= 12 and 1 <= d <= 31 and h <= 23 and mi <= 59 and s <= 60):
        return None
    # days from civil (proleptic Gregorian), exact for the comparisons made here
    yy = y - (1 if mo <= 2 else 0)
    era = yy // 400
    yoe = yy - era * 400
    doy = (153 * (mo + (-3 if mo > 2 else 9)) + 2) // 5 + d - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    days = era * 146097 + doe
    return days * 86400 + h * 3600 + mi * 60 + s + (float("0." + frac) if frac else 0.0)


def _expired(item, now_s):
    """True when the item is older than TTL_SEC or has no readable timestamp. Nothing expires without a now."""
    if now_s is None:
        return False
    at = _seconds(item.get("at"))
    if at is None:
        return True
    return now_s - at > TTL_SEC


def _valid_pending(item):
    return (isinstance(item, dict) and item.get("kind") in ("agent", "workflow") and _name(item.get("type")) is not None
            and isinstance(item.get("at"), str))


def _live(pending, now):
    """Valid, unexpired pending items in their original (oldest first) order."""
    if not isinstance(pending, list):
        return []
    now_s = _seconds(now)
    return [dict(i) for i in pending if _valid_pending(i) and not _expired(i, now_s)]


def _chain(state, create):
    ch = state.get("chain")
    if not isinstance(ch, dict):
        if not create:
            return None
        ch = {}
        state["chain"] = ch
    for k in ("pending", "agents"):
        if not isinstance(ch.get(k), list):
            ch[k] = []
    return ch


def _agent_link(agents, agent_id):
    """The newest link of agent_id, or None."""
    if agent_id is None or not isinstance(agents, list):
        return None
    for a in reversed(agents):
        if isinstance(a, dict) and a.get("agentId") == agent_id:
            return a
    return None


def _warn_depth(cfg):
    """chain.warnDepth of the effective config (rg_core owns its default and range); None when it is missing or not an
    int in 1..MAX_DEPTH, which skips the depth check."""
    ch = cfg.get("chain") if isinstance(cfg, dict) else None
    v = ch.get("warnDepth") if isinstance(ch, dict) else None
    return v if _is_int(v) and 1 <= v <= MAX_DEPTH else None


def _emit(x, action, summary):
    emit = x.get("emit") if isinstance(x, dict) else None
    if callable(emit):
        emit(action, summary)


# ---------------------------------------------------------------- pure helpers

def pair(pending, agent_type, prompt_id, now):
    """(pending', item | None, approx) for a SubagentStart (design 2.4(b)).

    Expired and malformed items are dropped first. Candidates are kind "agent" items with type == agent_type and
    promptId == prompt_id (a null prompt_id never matches). One candidate: consumed, "paired". Two or more: the oldest
    is consumed, "ambiguous", and the remaining candidates are marked "ambiguous": true so that the last leftover of a
    parallel batch is not later reported as "paired" (one marked candidate is "ambiguous" too). None and agent_type is workflow-subagent: the newest workflow item with that promptId
    (not consumed), "workflow". Otherwise "none"."""
    live = _live(pending, now)
    if not isinstance(prompt_id, str) or not prompt_id or not isinstance(agent_type, str) or not agent_type:
        return (live, None, "none")
    cand = [i for i, it in enumerate(live)
            if it.get("kind") == "agent" and it.get("type") == agent_type and it.get("promptId") == prompt_id]
    if cand:
        # Start order need not follow Pre order, so once a group (same type and promptId) had two or more
        # candidates, every later Start for it stays "ambiguous": the leftovers carry the mark (pending items are
        # open objects in the schema), and the last one never reads as an exact pair (D-2b-03, R-07).
        group = len(cand) > 1 or live[cand[0]].get("ambiguous") is True
        item = live.pop(cand[0])
        if group:
            for i in cand[1:]:
                live[i - 1]["ambiguous"] = True
        item.pop("ambiguous", None)
        return (live, item, "ambiguous" if group else "paired")
    if agent_type == WORKFLOW_AGENT_TYPE:
        for it in reversed(live):
            if it.get("kind") == "workflow" and it.get("promptId") == prompt_id:
                return (live, dict(it), "workflow")
    return (live, None, "none")


def ancestors(agents, item):
    """Agent types above item, nearest first, following caller links only while the link's approx is in LINK_APPROX
    (at most MAX_WALK steps; an agent seen twice ends the walk)."""
    out = []
    if not isinstance(item, dict) or not isinstance(agents, list):
        return out
    seen = {item.get("agentId")}
    cur = item
    for _ in range(MAX_WALK):
        if cur.get("approx") not in LINK_APPROX:
            break
        caller = _id(cur.get("caller"))
        if caller is None or caller in seen:
            break
        parent = _agent_link(agents, caller)
        if parent is None:
            break
        seen.add(caller)
        if isinstance(parent.get("type"), str):
            out.append(parent["type"])
        cur = parent
    return out


# ---------------------------------------------------------------- hook points

def on_pre(state, x):
    tool = x.get("tool")
    if tool in AGENT_TOOLS:
        kind, typ = "agent", _name(x.get("subagentType")) or DEFAULT_AGENT_TYPE
    elif tool == WORKFLOW_TOOL:
        kind, typ = "workflow", WORKFLOW_TYPE
    else:
        return None
    now = x.get("now")
    if not isinstance(now, str) or not now:
        return None
    ch = _chain(state, True)
    pending = _live(ch["pending"], now)
    pending.append({"kind": kind, "caller": _id(x.get("agentId")), "type": typ, "promptId": _id(x.get("promptId")),
                    "toolUseId": _id(x.get("toolUseId")), "inputHash": None, "at": now})
    ch["pending"] = pending[-MAX_PENDING:]
    return None


def on_start(state, x):
    agent_id = _id(x.get("agentId"))
    agent_type = _name(x.get("agentType"))
    now = x.get("now")
    if agent_id is None or agent_type is None or not isinstance(now, str) or not now:
        return None
    ch = _chain(state, True)
    pending, item, approx = pair(ch["pending"], agent_type, _id(x.get("promptId")), now)
    ch["pending"] = pending[-MAX_PENDING:]
    agents = [a for a in ch["agents"] if isinstance(a, dict) and a.get("agentId") != agent_id]

    caller = _id(item.get("caller")) if item else None
    plink = _agent_link(agents, caller)
    pdepth = plink.get("depth") if plink is not None and _is_int(plink.get("depth")) else None
    unit_id, parent_id, depth, input_hash = None, None, None, None
    if approx == "paired":
        unit_id = _id(item.get("toolUseId"))
        if caller is None:
            depth = 1
        elif plink is not None:
            parent_id = _id(plink.get("unitId"))
            depth = pdepth + 1 if pdepth is not None else None
    elif approx == "workflow":
        parent_id = _id(item.get("toolUseId"))
        base = 0 if caller is None else pdepth
        depth = base + 2 if base is not None else None
    elif approx == "ambiguous":
        unit_id = _id(item.get("toolUseId"))
    if approx in ("paired", "ambiguous"):
        h = item.get("inputHash")
        input_hash = h if isinstance(h, str) and _HEX16_RE.match(h) else None
    if depth is not None and not 1 <= depth <= MAX_DEPTH:
        depth = None

    link = {"agentId": agent_id, "type": agent_type, "unitId": unit_id, "parentId": parent_id, "depth": depth,
            "approx": approx, "inputHash": input_hash, "sideEffects": 0, "at": now, "caller": caller}
    agents.append(link)
    ch["agents"] = agents[-MAX_AGENTS:]

    if agent_type in ancestors(agents, link):
        _emit(x, "cycle", "cycle " + (unit_id or agent_id))
        esc = state.get("escalation")
        # a breaker escalation (sameError / noProgress / maxRetries) is kept; the event line is the record of record
        if not isinstance(esc, dict) or esc.get("reason") == "cycle":
            state["escalation"] = {"reason": "cycle", "at": now, "scope": "agent", "agentId": agent_id}
    warn_depth = _warn_depth(x.get("cfg"))
    if depth is not None and warn_depth is not None and depth > warn_depth:
        _emit(x, "depth_warn", "depth_warn %d %s" % (depth, unit_id or agent_id))
    return None


def _after_tool(state, x):
    tool = x.get("tool")
    ch = _chain(state, False)
    if ch is None:
        return None
    if tool in AGENT_TOOLS:
        uid = _id(x.get("toolUseId"))
        if uid is None:
            return None
        link = None
        for a in reversed(ch["agents"]):
            if isinstance(a, dict) and a.get("unitId") == uid:
                link = a
                break
        if link is None:
            return None
        for u in state.get("units") if isinstance(state.get("units"), list) else []:
            if isinstance(u, dict) and u.get("unitId") == uid:
                se = link.get("sideEffects")
                approx = link.get("approx")
                u["agentId"] = _id(link.get("agentId"))
                u["parentId"] = _id(link.get("parentId"))
                u["depth"] = link.get("depth") if _is_int(link.get("depth")) else None
                u["parentApprox"] = approx if approx in ("paired", "ambiguous", "workflow", "none") else None
                h = link.get("inputHash")
                u["inputHash"] = h if isinstance(h, str) and _HEX16_RE.match(h) else None
                u["sideEffects"] = se if _is_int(se) and se >= 0 else None
        return None
    if tool in EDIT_TOOLS or tool in SHELL_TOOLS:
        link = _agent_link(ch["agents"], _id(x.get("agentId")))
        if link is not None:
            se = link.get("sideEffects")
            link["sideEffects"] = (se if _is_int(se) and se >= 0 else 0) + 1
    return None


def on_post(state, x):
    return _after_tool(state, x)


def on_fail(state, x):
    return _after_tool(state, x)
