"""Agent input hash and cache_hit observation (REQ-015, D-2b-03). Record only: no reuse, no enforcement.

key(type, prompt, head) hashes the normalized input of one Agent/Task call; only the 16 hex digest is ever stored (the
prompt text is read for hashing and dropped, AC-015-2). hit(units, h) is the conservative decision of D-2b-03: a
previous unit counts only when its side effects were attributed and are zero. Every unknown (no agent_id, ambiguous or
workflow link, evicted link, unreadable HEAD) means "no hit": a wrong answer can only be a missed cache_hit.

Pure module: no files, time, environment or stdin; everything arrives in x. Imports only the standard library and
rg_events / rg_signals / rg_mask (case p2.hooks.skel.imports).
"""
import hashlib

REQUIRE_APPROX = ("paired",)   # parentApprox values a previous unit needs for a hit (conservative)
HASH_LEN = 16                  # hex chars kept of the sha256 digest (chain.pending / chain.agents / units inputHash)
AGENT_TOOLS = ("Agent", "Task")


def key(type_, prompt, head):
    """16 hex of sha256(type, whitespace-normalized prompt, git HEAD); None when head or prompt is unusable.

    head None (HEAD unreadable) gives no hash at all: hashing an empty head would make calls on different commits look
    the same (D-2b-03, addendum-2b). type_ None stands for the default subagent type ("")."""
    if not isinstance(head, str) or not head:
        return None
    if not isinstance(prompt, str):
        return None
    if type_ is None:
        type_ = ""
    if not isinstance(type_, str):
        return None
    text = type_ + "\0" + " ".join(prompt.split()) + "\0" + head
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()[:HASH_LEN]


def _side_effects_zero(v):
    return isinstance(v, int) and not isinstance(v, bool) and v == 0


def _eligible(u, h):
    return (isinstance(u, dict)
            and u.get("inputHash") == h
            and u.get("loopState") == "done"
            and u.get("parentApprox") in REQUIRE_APPROX
            and isinstance(u.get("agentId"), str) and u.get("agentId") != ""
            and _side_effects_zero(u.get("sideEffects"))
            and isinstance(u.get("unitId"), str) and u.get("unitId") != "")


def hit(units, h):
    """unitId of the latest unit meeting every D-2b-03 condition for hash h, else None.

    Conditions: same inputHash, loopState "done", parentApprox in REQUIRE_APPROX, agentId a string, sideEffects an
    integer (not bool) equal to 0. Latest = last in units order (units are appended)."""
    if not isinstance(h, str) or not h or not isinstance(units, list):
        return None
    for u in reversed(units):
        if _eligible(u, h):
            return u["unitId"]
    return None


def _pending_item(state, tool_use_id):
    """The agent pending item rg_chain.on_pre made for this call (same toolUseId), latest first; None when absent."""
    chain = state.get("chain")
    if not isinstance(chain, dict):
        return None
    pending = chain.get("pending")
    if not isinstance(pending, list):
        return None
    for item in reversed(pending):
        if isinstance(item, dict) and item.get("kind") == "agent" and item.get("toolUseId") == tool_use_id:
            return item
    return None


def on_pre(state, x):
    """Agent/Task only: write the input hash into the pending item made by rg_chain.on_pre for this call and emit
    cache_hit when hit() finds a previous unit. No pending item (chain off or restored) -> no-op (design 9.4)."""
    if not isinstance(state, dict) or not isinstance(x, dict):
        return None
    if x.get("tool") not in AGENT_TOOLS:
        return None
    tool_use_id = x.get("toolUseId")
    if not isinstance(tool_use_id, str) or not tool_use_id:
        return None
    item = _pending_item(state, tool_use_id)
    if item is None:
        return None
    h = key(x.get("subagentType"), x.get("promptText"), x.get("head"))
    item["inputHash"] = h
    if h is None:
        return None
    unit_id = hit(state.get("units"), h)
    emit = x.get("emit")
    if unit_id is not None and callable(emit):
        emit("cache_hit", "cache_hit " + unit_id)
    return None
