"""PreCompact summary lines from the session state (REQ-014, D-2b-08).

render(state, max_lines=60, max_chars=10000, max_units=20) -> list[str]
    Plain text lines, each starting with PREFIX, at most max_lines lines and max_chars characters in total (a line
    counts len(line) + 1 for its newline, the same rule as record.py). Fixed template (design 2.4(b)):
        [runguard] run status=<status> phase=<phase> sdlc=<sdlcSlug>
        [runguard] signals <id>=<value> ...           (the run's required signals, circuitBreaker.requiredSignals)
        [runguard] edits <progress.editCount>
        [runguard] open units <n>
        [runguard] unit unitId=<id> name=<name>       (open units: loopState not in CLOSED_LOOP_STATES, oldest first,
                                                       at most max_units lines; fields are UNIT_FIELDS)
        [runguard] … and <N> more                     (only when open units were left out)
    Only identifier-shaped strings are shown (TOKEN_RE, else "?"); signal values are true / false / null / an integer
    (else "?"). Tool-derived strings (summary, exitReason, prompts, responses) are never read. When the bounds are
    tight, unit lines are dropped first (counted in the "more" line), then the trailing lines.
on_compact(state, x)
    Extends x["out"] with render(state) when x["caps"]["PRECOMPACT_STDOUT"] is True and x["out"] is a list. The
    RUNGUARD_COMPACT switch is checked by rg_feat before the call; state is never changed.

Pure module: no files, time, environment or stdin; everything arrives in x.
Imports only the standard library and rg_events / rg_signals / rg_mask (case p2.hooks.skel.imports).
"""
import re

PREFIX = "[runguard] "
UNIT_FIELDS = ("unitId", "name")   # the only unit fields a summary line shows (no tool-derived strings)
# Closed unit states. rg_compact may not import rg_runs (case p2.hooks.skel.imports), so this is the one definition;
# case p3.3a.cons.runsconst.01 keeps it disjoint from rg_runs.OPEN_LOOP_STATES and holding the state a run end writes.
CLOSED_LOOP_STATES = ("done", "failed")
TOKEN_RE = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")
MAX_SIGNALS = 16
MORE = "… and %d more"
UNKNOWN = "?"
NONE = "-"


def _token(v):
    """An identifier-shaped string as is, None as NONE, anything else as UNKNOWN."""
    if v is None:
        return NONE
    if isinstance(v, str) and TOKEN_RE.match(v):
        return v
    return UNKNOWN


def _value(v):
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, int):
        return str(v)
    return UNKNOWN


def _dict(v):
    return v if isinstance(v, dict) else {}


def _required(state):
    """The run's required signal ids (state copy of breaker.requiredSignals), identifier-shaped, unique, bounded."""
    req = _dict(state.get("circuitBreaker")).get("requiredSignals")
    out = []
    for s in req if isinstance(req, list) else []:
        if isinstance(s, str) and TOKEN_RE.match(s) and s not in out:
            out.append(s)
        if len(out) >= MAX_SIGNALS:
            break
    return out


def _open_units(state):
    units = state.get("units")
    return [u for u in (units if isinstance(units, list) else [])
            if isinstance(u, dict) and u.get("loopState") not in CLOSED_LOOP_STATES]


def _header(state):
    run = _dict(state.get("run"))
    crit = _dict(state.get("exitCriteria"))
    req = _required(state)
    edits = _dict(state.get("progress")).get("editCount")
    sig = " ".join("%s=%s" % (s, _value(crit.get(s))) for s in req) if req else NONE
    return [
        PREFIX + "run status=%s phase=%s sdlc=%s" % (_token(run.get("status")), _token(run.get("phase")),
                                                      _token(run.get("sdlcSlug"))),
        PREFIX + "signals " + sig,
        PREFIX + "edits " + (_value(edits) if isinstance(edits, int) and not isinstance(edits, bool) else UNKNOWN),
    ]


def _unit_line(u):
    return PREFIX + "unit " + " ".join("%s=%s" % (f, _token(u.get(f))) for f in UNIT_FIELDS)


def _fits(lines, max_lines, max_chars):
    return len(lines) <= max_lines and sum(len(l) + 1 for l in lines) <= max_chars


def _assemble(head, unit_lines, total):
    more = total - len(unit_lines)
    return head + unit_lines + ([PREFIX + MORE % more] if more > 0 else [])


def render(state, max_lines=60, max_chars=10000, max_units=20):
    """Summary lines, each starting with PREFIX, within max_lines lines and max_chars characters."""
    if not isinstance(state, dict):
        return []
    max_lines = max_lines if isinstance(max_lines, int) and max_lines > 0 else 0
    max_chars = max_chars if isinstance(max_chars, int) and max_chars > 0 else 0
    max_units = max_units if isinstance(max_units, int) and max_units > 0 else 0
    opened = _open_units(state)
    head = _header(state) + [PREFIX + "open units %d" % len(opened)]
    unit_lines = [_unit_line(u) for u in opened[:max_units]]
    while unit_lines and not _fits(_assemble(head, unit_lines, len(opened)), max_lines, max_chars):
        unit_lines.pop()
    lines = _assemble(head, unit_lines, len(opened))
    while lines and not _fits(lines, max_lines, max_chars):
        lines.pop()
    return lines


def on_compact(state, x):
    caps = x.get("caps") if isinstance(x, dict) else None
    out = x.get("out") if isinstance(x, dict) else None
    if not isinstance(caps, dict) or caps.get("PRECOMPACT_STDOUT") is not True or not isinstance(out, list):
        return None
    out.extend(render(state))
    return None
