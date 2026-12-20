"""Workflow result from a <task-notification> prompt: signal values only, no strings stored (REQ-011, REQ-008).

parse(text)           -> {taskId, toolUseId, status, result: dict | None} or None (not a usable notification)
on_notify(state, x)   -> None; closes the matching launched Workflow unit and records its signals

The notification arrives inline in the UserPromptSubmit prompt (x["noteText"], parsed only, never stored):
  <task-notification> <task-id>T</task-id> <tool-use-id>U</tool-use-id> <status>completed</status>
                      <result>{...returned JSON...}</result> ... </task-notification>
Only the first MAX_BYTES of the prompt are read. The ids must match ID_RE and the status STATUS_RE; the header tags are
looked up outside the <result> body.
The body runs from the top-level "<result>" (the first one after the header) to the last "</result>" and is the result
only when the whole body is one JSON object; JSON strings in it may hold any tag literal ("<result>", "</result>").
Nothing is retried: when the body is not a JSON object the result is None and no other "<result>" is tried, so a
"<result>{...}" quoted inside a failed body is never taken.
Finding the top-level "<result>" (_starts): the summary (FREE_TEXT) is free text and may hold any tag literal, even
"</summary>" and "<result>", so it may end at any "</summary>". Each reading of the header gives a candidate: the first
"<result>" after the prefix when no "<summary>" comes before it, else the first "<result>" after some "</summary>".
A candidate counts only when the header text outside the summary is well nested (known elements such as task-id,
output-file, status, usage with its children, and unknown well-nested elements, in any order). The real "<result>" is
always one candidate; text inside the summary or the body can only add others. So the result is taken only when exactly
one candidate is left; several (a summary that injects "</summary><result>{..." before the real "<result>", or a body
that quotes "</summary>" ... "<result>" after it) or none give result None. That ambiguity is the one documented loss:
a JSON body or summary holding "</summary>" followed later by "<result>" gives no result (fail-safe: the abandoned rule
closes the unit later). No JSON object body, or a body that does not close within the first MAX_BYTES (a documented
limit), gives result None.

on_notify (caps WORKFLOW_RESULT_IN_NOTIFICATION must be True): the target is the one unit with kind "workflow",
loopState "launched" and every MATCH_KEYS field equal to the notification (unitId <- toolUseId, taskId <- taskId).
completed + dict result: rg_signals.workflow_signals -> rg_signals.apply_signals, unit done. Any other status: unit
failed with exitReason "workflow_<status>". completed without a usable result: nothing changes (the abandoned rule
closes the unit later). Only bool/int signal values, loopState, endedAt and exitReason are written.

Pure module: no files, time, environment or stdin; everything arrives in x.
Imports only the standard library and rg_events / rg_signals / rg_mask (case p2.hooks.skel.imports).
"""
import json, re

import rg_signals

PREFIX = "<task-notification>"
MAX_BYTES = 65536                  # only the first 64 KiB of the prompt is read
MATCH_KEYS = ("unitId", "taskId")  # both must match the target unit
CAP = "WORKFLOW_RESULT_IN_NOTIFICATION"
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
STATUS_RE = re.compile(r"^[a-z_]{1,32}$")
COMPLETED = "completed"

# unit field -> parse() field
_NOTE_FIELD = {"unitId": "toolUseId", "taskId": "taskId"}
_RESULT_OPEN, _RESULT_CLOSE = "<result>", "</result>"
_TAGS = (("taskId", "task-id"), ("toolUseId", "tool-use-id"), ("status", "status"))
FREE_TEXT = "summary"              # the one free-text header element (any tag literal may appear in it)
_SUM_OPEN = "<" + FREE_TEXT + ">"
_TAG_RE = re.compile(r"<(/?)([A-Za-z][A-Za-z0-9_-]{0,63})\s*(/?)>")


def _head(text):
    """text cut to its first MAX_BYTES UTF-8 bytes (a split character at the cut is dropped)."""
    raw = text.encode("utf-8", "surrogatepass")
    if len(raw) <= MAX_BYTES:
        return text
    return raw[:MAX_BYTES].decode("utf-8", "ignore")


def _tag(text, name):
    """Stripped body of the first <name>...</name>, or None."""
    m = re.search(r"<" + name + r">([^<]{0,256})</" + name + r">", text)
    return m.group(1).strip() if m else None


def _result(body):
    try:
        d = json.loads(body)
    except (ValueError, RecursionError):
        return None
    return d if isinstance(d, dict) else None


def _nested(text, lo, hi):
    """True when the tags in text[lo:hi] are well nested (self-closing tags and a lone "<" are text)."""
    stack = []
    for m in _TAG_RE.finditer(text, lo, hi):
        if m.group(3):
            continue
        if not m.group(1):
            stack.append(m.group(2))
        elif not stack or stack.pop() != m.group(2):
            return False
    return not stack


def _starts(text):
    """Set of candidate positions of the top-level "<result>" (see the module docstring); linear in len(text)."""
    p0 = text.find(PREFIX) + len(PREFIX)
    first, so = text.find(_RESULT_OPEN, p0), text.find(_SUM_OPEN, p0)
    if first < 0:
        return set()
    if so < 0 or first < so:               # no summary before it: the first "<result>" is the only reading
        return {first} if _nested(text, p0, first) else set()
    if not _nested(text, p0, so):
        return set()
    out, lo, r = set(), so + len(_SUM_OPEN), first
    while r >= 0:
        # summary ends at some "</summary>" in text[lo:r]; text after it up to r must be well nested
        stack = []
        for m in reversed(list(_TAG_RE.finditer(text, lo, r))):
            name, closing = m.group(2), bool(m.group(1))
            if m.group(3):
                continue
            if closing and name == FREE_TEXT and not stack:
                out.add(r)
                break
            if closing:
                stack.append(name)
            elif stack and stack[-1] == name:
                stack.pop()
            else:
                break                      # an unmatched opening tag: no earlier "</summary>" reads well either
        lo = r + len(_RESULT_OPEN)
        r = text.find(_RESULT_OPEN, lo)
    return out


def parse(text):
    """{taskId, toolUseId, status, result: dict | None} or None when text is not a usable notification."""
    if not isinstance(text, str):
        return None
    text = _head(text)
    if not text.lstrip().startswith(PREFIX):
        return None
    result, header = None, text
    starts = _starts(text)
    start = min(starts) if len(starts) == 1 else -1
    cut = start if start >= 0 else text.find(_RESULT_OPEN)
    if cut >= 0:
        end = text.rfind(_RESULT_CLOSE)
        if end >= cut + len(_RESULT_OPEN):
            header = text[:cut] + text[end + len(_RESULT_CLOSE):]
            if start >= 0:
                result = _result(text[cut + len(_RESULT_OPEN):end])
        else:
            header = text[:cut]            # unclosed (cut) result: no result, header tags before it only
    out = {}
    for key, tag in _TAGS:
        v = _tag(header, tag)
        if v is None or not (STATUS_RE if key == "status" else ID_RE).match(v):
            return None
        out[key] = v
    out["result"] = result
    return out


def _target(units, note):
    """The one launched Workflow unit matching note on every MATCH_KEYS field, or None (none or several)."""
    if not isinstance(units, list):
        return None
    found = []
    for u in units:
        if not isinstance(u, dict) or u.get("kind") != "workflow" or u.get("loopState") != "launched":
            continue
        if all(isinstance(u.get(k), str) and u.get(k) == note.get(_NOTE_FIELD.get(k, k)) for k in MATCH_KEYS):
            found.append(u)
    return found[0] if len(found) == 1 else None


def on_notify(state, x):
    caps = x.get("caps") if isinstance(x, dict) else None
    if not isinstance(state, dict) or not isinstance(caps, dict) or caps.get(CAP) is not True:
        return None
    note = parse(x.get("noteText"))
    if note is None:
        return None
    unit = _target(state.get("units"), note)
    if unit is None:
        return None
    now = x.get("now") if isinstance(x.get("now"), str) else None
    if note["status"] == COMPLETED:
        if not isinstance(note["result"], dict):
            return None
        sigs = rg_signals.workflow_signals(note["result"])
        rg_signals.apply_signals(state, sigs, x.get("seq"))
        unit["loopState"], unit["endedAt"], unit["exitReason"] = "done", now, None
    else:
        unit["loopState"], unit["endedAt"], unit["exitReason"] = "failed", now, "workflow_" + note["status"]
    return None
