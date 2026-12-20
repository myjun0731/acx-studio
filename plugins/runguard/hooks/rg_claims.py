"""Edit claims: who edited which file recently (act-prd-phase2c D-2c-01/02/11/16, design 2.3(h)). Pure module: no
file, clock or environment access; the document I/O arrives as x["claimsIO"] (rg_store.update_doc) and the time as
x["nowEpoch"]. Imports rg_scope and the stdlib only.

  owner(agent_id, session_id, caps) -> owner string | None
  apply(doc, key, own, now_epoch, ttl=TTL_SEC, cap=CAP) -> (doc2, conflicting owner | None)
  decide_edit(x) -> (decision | None, rule | None)

Owner (D-2c-01/02): the agent id when caps EDIT_PRE_AGENT_ID is True and the id matches ID_RE, otherwise
"main:" + session_id[:12] (session_id must match ID_RE too); None when neither applies (the edit is not claimed).

claims.json (D-2c-11): {"v": 1, "items": [{"k": hex16, "o": owner, "at": ISO, "r": ISO | null}], "conflicts": int}.
k is rg_scope.path_key of the root-relative path (the path text is never stored; a worktree prefix is kept, so the
same file in another worktree is another key). An item lives while 0 <= now - at < ttl (FUTURE_SKEW_SEC of clock skew
tolerated; an item further in the future is dropped so it cannot hold a claim forever). r is the last time a
claim_conflict event was reported for the item: within ttl of r a new conflict only increments "conflicts" (one event
per path per ttl). At most cap items: the oldest "at" are evicted. Unknown top-level and item keys are kept.

decide_edit: no owner, no root-relative path (outside root or root itself), no claimsIO or no epoch -> (None, None)
without I/O. A failed document update (lock timeout, write failure) -> (None, None); its notice is the adapter's.
A reported conflict -> x["emit"]("claim_conflict", "claim_conflict <previous owner>"); claims.mode "ask" -> ("ask",
"CL"), otherwise (None, None) (observe).
"""
import json
import re
import time

import rg_scope

TTL_SEC = 120
CAP = 200
VERSION = 1
FUTURE_SKEW_SEC = 1.0
ID_RE = r"^[A-Za-z0-9_-]{1,128}$"
MAIN_PREFIX = "main:"
SID_CHARS = 12
EVENT_ACTION = "claim_conflict"
RULE = "CL"

_ID = re.compile(ID_RE)
_KEY = re.compile(r"^[0-9a-f]{16}$")
_DEVICE_RE = re.compile(r"^[\\/]{2}[?.][\\/](?=[A-Za-z]:([\\/]|$))")   # Win32 device prefix of a drive path
_ISO = re.compile(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?Z$")


def _id_ok(v):
    return isinstance(v, str) and _ID.match(v) is not None


def _caps_flag(caps, name):
    if isinstance(caps, dict):
        return caps.get(name) is True
    return getattr(caps, name, None) is True


def owner(agent_id, session_id, caps):
    """The claim owner of one edit (D-2c-01), or None when the edit cannot be attributed."""
    if _caps_flag(caps, "EDIT_PRE_AGENT_ID") and _id_ok(agent_id):
        return agent_id
    if _id_ok(session_id):
        return MAIN_PREFIX + session_id[:SID_CHARS]
    return None


def _iso(epoch):
    """Same shape as the hook adapters' now ("...SS.fffZ", milliseconds truncated)."""
    t = max(float(epoch), 0.0)
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + ".%03dZ" % int((t % 1) * 1000)


def _epoch(v):
    """Seconds since the epoch of an ISO UTC "YYYY-MM-DDTHH:MM:SS[.fff]Z" string, or None."""
    if not isinstance(v, str):
        return None
    m = _ISO.match(v)
    if m is None:
        return None
    try:
        y, mo, d, h, mi, s = (int(m.group(i)) for i in range(1, 7))
        frac = m.group(7)
        if not (1 <= mo <= 12 and 1 <= d <= 31 and h <= 23 and mi <= 59 and s <= 60):
            return None
        base = _days(y, mo, d) * 86400 + h * 3600 + mi * 60 + s
        return base + (int(frac) / (10 ** len(frac)) if frac else 0.0)
    except (ValueError, OverflowError):
        return None


def _days(y, m, d):
    """Days from 1970-01-01 to the proleptic Gregorian date y-m-d (UTC; same result as calendar.timegm // 86400)."""
    y -= m <= 2
    era = y // 400
    yoe = y - era * 400
    doy = (153 * (m + (-3 if m > 2 else 9)) + 2) // 5 + d - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    return era * 146097 + doe - 719468


def _live(at_epoch, now, ttl):
    if at_epoch is None:
        return False
    age = now - at_epoch
    return -FUTURE_SKEW_SEC <= age < ttl


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and v not in (float("inf"),
                                                                                       float("-inf"))


def apply(doc, key, own, now_epoch, ttl=TTL_SEC, cap=CAP):
    """(updated copy of doc, previous owner when a conflict event is due | None). Pure; doc is not changed.

    Steps: drop malformed and expired items -> the item of key held by another owner counts a conflict
    ("conflicts" + 1); the event is due unless that item's r is within ttl, and r becomes now when it is due -> the
    item becomes (key, own, now) keeping its other keys (a new item has r null) -> evict the oldest beyond cap."""
    if not isinstance(key, str) or not _KEY.match(key) or not isinstance(own, str) or not own \
            or not _is_num(now_epoch):
        return (json.loads(json.dumps(doc)) if isinstance(doc, dict) else {}), None
    d = dict(doc) if isinstance(doc, dict) else {}
    now = float(now_epoch)
    ttl = ttl if _is_num(ttl) and ttl > 0 else TTL_SEC
    cap = cap if isinstance(cap, int) and not isinstance(cap, bool) and cap >= 1 else CAP
    now_iso = _iso(now)

    kept = []
    for it in d.get("items") if isinstance(d.get("items"), list) else []:
        if not isinstance(it, dict) or not isinstance(it.get("k"), str) or not isinstance(it.get("o"), str):
            continue
        at = _epoch(it.get("at"))
        if _live(at, now, ttl):
            kept.append((at, dict(it)))

    conflicts = d.get("conflicts")
    conflicts = conflicts if isinstance(conflicts, int) and not isinstance(conflicts, bool) and conflicts >= 0 else 0
    conflict = None
    mine = None
    for at, it in kept:
        if it["k"] == key:
            mine = it
            break
    if mine is None:
        kept.append((now, {"k": key, "o": own, "at": now_iso, "r": None}))
    else:
        if mine["o"] != own:
            conflicts += 1
            r = _epoch(mine.get("r"))
            if not (r is not None and -FUTURE_SKEW_SEC <= now - r < ttl):
                conflict = mine["o"]
                mine["r"] = now_iso
        elif "r" not in mine:
            mine["r"] = None
        mine["o"] = own
        mine["at"] = now_iso
        kept = [(now, it) if it is mine else (at, it) for at, it in kept]

    if len(kept) > cap:
        order = sorted(range(len(kept)), key=lambda i: (kept[i][0], i))
        drop = set(order[:len(kept) - cap])
        kept = [p for i, p in enumerate(kept) if i not in drop]

    d["v"] = VERSION
    d["items"] = [it for _at, it in kept]
    d["conflicts"] = conflicts
    return d, conflict


def _mode(cfg):
    claims = cfg.get("claims") if isinstance(cfg, dict) else None
    mode = claims.get("mode") if isinstance(claims, dict) else None
    return mode if isinstance(mode, str) else "observe"


def _rel(x):
    """(root-relative path of the edited file, nt) or None (outside root, root itself or unusable input)."""
    path, root = x.get("path"), x.get("root")
    if not isinstance(path, str) or not path or not isinstance(root, str) or not root:
        return None
    base = x.get("base") if isinstance(x.get("base"), str) and x.get("base") else root
    if x.get("nt") or rg_scope.is_nt(root):
        path = _DEVICE_RE.sub("", path)     # \\?\C:\a and \\.\C:\a name C:\a
    n, nt = rg_scope.resolve(path, base)
    nt = bool(nt or x.get("nt") or rg_scope.is_nt(root))
    rel = rg_scope.rel_of(n, root)
    if not rel:
        return None
    return rel, nt


def decide_edit(x):
    """Record the edit's claim and report a conflict (see the module docstring)."""
    if not isinstance(x, dict):
        return (None, None)
    if _mode(x.get("cfg")) == "off":
        return (None, None)
    own = owner(x.get("agentId"), x.get("sessionId"), x.get("caps"))
    io = x.get("claimsIO")
    now = x.get("nowEpoch")
    if own is None or not callable(io) or not _is_num(now):
        return (None, None)
    r = _rel(x)
    if r is None:
        return (None, None)
    rel, nt = r
    key = rg_scope.path_key(rel, nt)
    ttl, cap = TTL_SEC, CAP     # read at call time (sensitivity tests patch the module constants)

    res = io(lambda doc: apply(doc, key, own, now, ttl, cap))
    if not isinstance(res, dict) or res.get("ok") is not True:
        return (None, None)
    conflict = res.get("result")
    if not isinstance(conflict, str) or not conflict:
        return (None, None)
    emit = x.get("emit")
    if callable(emit):
        emit(EVENT_ACTION, EVENT_ACTION + " " + conflict)
    if _mode(x.get("cfg")) == "ask":
        return ("ask", RULE)
    return (None, None)
