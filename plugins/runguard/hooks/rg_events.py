"""Event line contract v2: the one place that shapes an events.jsonl line.

Pure module: no file, clock, environment or stdin access. Time arrives as the `now` argument
(ISO 8601 string). Imports no other rg_* module. Imported by rg_feat and rg_store at module level and by
breaker.py, edit.py and record.py inside their event-building functions.
Contract: act-prd-phase2b design 2.3 (event v2), D-2b-01; act-prd-phase2c D-2c-07 (VERSION changes only when the line
shape changes; adding an enum value is a v2 revision); schema docs/prd-ecosystem/schemas/event.v2.schema.json.
The constants below must equal that schema (scripts/hooktest_events.py enum_sync, case p2.ver.event.enum).
"""

import re

VERSION = 2

# v1 events + PreToolUse, SubagentStart, PreCompact + StopFailure (Phase 3, D-3-20: an enum value added within v2,
# "v" unchanged) (event.v2.schema.json "event" enum, same order).
EVENTS = ("PostToolUse", "PostToolUseFailure", "SessionStart", "Stop", "SubagentStop", "UserPromptSubmit", "Breaker",
          "PreToolUse", "SubagentStart", "PreCompact", "StopFailure")

# v1 breaker actions (null included) + derived actions cycle, depth_warn, budget_warn, cache_hit
# + claim_conflict (2c, D-2c-07: an enum value added within v2, "v" unchanged)
# (event.v2.schema.json "action" enum, same order).
ACTIONS = ("none", "background", "cap", "met", "unknown", "stale", "escalate", "block", "would_block", "demoted",
           "reset", "mark", "notify", None, "cycle", "depth_warn", "budget_warn", "cache_hit", "claim_conflict")

# Derived event actions: same "event" value as the base event, summary "<action> <id>" (identifiers only).
DERIVED_ACTIONS = ("cycle", "depth_warn", "budget_warn", "cache_hit")

# Fixed key order of a built line (event.v2.schema.json "required"); the optional "spill" key is added by the store.
KEYS = ("v", "seq", "ts", "event", "tool_name", "sessionId", "agentId", "unitId", "ok", "summary", "sig", "kind",
        "action", "promptId")

# Keys build() takes through **fields; every other key is fixed by the positional arguments.
FIELD_KEYS = ("unitId", "ok", "summary", "sig", "kind", "action")

SUMMARY_MAX = 200
PROMPT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _prompt_id_value(value):
    if isinstance(value, str) and PROMPT_ID_RE.fullmatch(value):
        return value
    return None


def prompt_id(hook_input):
    """The hook input's prompt_id when it is a string matching PROMPT_ID_RE, otherwise None (missing, wrong type,
    empty, longer than 64 characters or any other character)."""
    if not isinstance(hook_input, dict):
        return None
    return _prompt_id_value(hook_input.get("prompt_id"))


def build(event, session_id, agent_id, tool_name, now, prompt_id, **fields):
    """One v2 event line as a dict in KEYS order, "v" = VERSION and "seq" None (the store assigns it).

    fields may set unitId, ok, summary, sig, kind and action (defaults None, summary ""); any other key raises
    TypeError. summary is cut to SUMMARY_MAX characters; a prompt_id that does not match PROMPT_ID_RE becomes None.
    The values are not checked against EVENTS/ACTIONS here: the callers pass module constants and the case files
    validate the result against event.v2.schema.json.
    """
    unknown = sorted(k for k in fields if k not in FIELD_KEYS)
    if unknown:
        raise TypeError("build() got unexpected field(s): " + ", ".join(unknown))
    summary = fields.get("summary")
    summary = summary[:SUMMARY_MAX] if isinstance(summary, str) else ""
    return {
        "v": VERSION,
        "seq": None,
        "ts": now,
        "event": event,
        "tool_name": tool_name,
        "sessionId": session_id,
        "agentId": agent_id,
        "unitId": fields.get("unitId"),
        "ok": fields.get("ok"),
        "summary": summary,
        "sig": fields.get("sig"),
        "kind": fields.get("kind"),
        "action": fields.get("action"),
        "promptId": _prompt_id_value(prompt_id),
    }
