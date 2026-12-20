"""Exit-criteria signal extraction, unit records and edit fingerprints (pure: no files, time, env or stdin).

extract(tool_name, event, tool_input, payload, cfg, caps)   -> {signal: value} for the signals this event updates
unit_from_agent(tool_input, tool_response, hook_input, units, caps, post, now) -> one units[] entry
edit_fingerprint(tool_name, tool_input, root)               -> 12 hex or None
apply_signals(state, sigs, seq, scope=None)                 -> None; records sigs in exitCriteria(+Seq)

Signals (design 2.9, AC-009-1): testsPass, buildOk, lintOk, unresolvedHigh, checkRefs, checkSkills, uiTestsPass.
  testsPass       Workflow result: phase "test" -> passed; phase "review" with testsPass False -> False;
                  deliver shape (status + test keys) -> test.passed; passed must be a JSON bool (a string such as
                  "false" or a number gives no signal);
                  no phase, bool passed + int total/failedCount (AC-011-1) -> passed and failedCount == 0
  unresolvedHigh  Workflow result: review unresolvedHigh, deliver review.unresolvedHigh (int only)
  buildOk         Workflow result: implementation buildOk, deliver implementation.buildOk (bool only);
                  or a shell command matching signals.buildCommands (PostToolUse -> True, PostToolUseFailure -> False)
  lintOk          a shell command matching signals.lintCommands (same rule)
  checkRefs       check_refs.py without --self-test: last "[refcheck] ERROR n" in stdout/error -> n == 0;
                  no match -> unchanged on PostToolUse, False on PostToolUseFailure
  checkSkills     check_skills.py, same rule with "[skillcheck] ERROR n"
  uiTestsPass     a shell command matching signals.uiCommands (same rule as buildOk), counted only when the chain
                  segment holding the match has none of --list, --help, -h, --version, -u, --update-snapshots,
                  --pass-with-no-tests (or a short cluster with "u") and the exit code is that run's own (no "||"
                  before it, no "!", only "&&" after it); optional signal: the key appears only when observed
                  (phase 2d, D-2d-05, D-2d-06; review-08)
Workflow results are read only when caps WORKFLOW_RESPONSE_STRUCTURED is true. When false (Q-14: the response is an
async_launched receipt), no signal comes from a Workflow response and no JSON is guessed from strings.
Raw tool input and output are never returned. Imports no other rg_* module.
"""
import hashlib, json, ntpath, posixpath, re

SHELL_TOOLS = ("Bash", "PowerShell")
EDIT_TOOLS = ("Edit", "Write", "MultiEdit", "NotebookEdit")
POST, FAIL = "PostToolUse", "PostToolUseFailure"
MAX_COMMAND_PATTERNS = 10
MAX_PATTERN_CHARS = 200
_PARENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_SELF_TEST = re.compile(r"(?:^|\s)--self-test(?=$|[\s=\"'])")
# uiTestsPass segment rule (phase 2d 2.3(c)): listing, help, version and snapshot update runs are not test passes.
# A quoted flag and a short cluster holding "u" (-xu, -uall) count as the flag; --pass-with-no-tests can pass with no
# test run.
_UI_SKIP = re.compile(r"(?:^|[\s\"'])(?:--list|--help|-h|--version|-u|--update-snapshots|--pass-with-no-tests"
                      r"|-(?!-)[A-Za-z]*u[^\s\"'=]*)(?=$|[\s=\"'])")
_SEG_SEP = re.compile(r"[;&|\n]")
_MAX_UI_MATCHES = 8
_SCRIPTS = (
    ("checkRefs", re.compile(r"(?:^|[\s\"'/\\])check_refs\.py(?=$|[\s\"'])"), re.compile(r"\[refcheck\] ERROR (\d+)")),
    ("checkSkills", re.compile(r"(?:^|[\s\"'/\\])check_skills\.py(?=$|[\s\"'])"),
     re.compile(r"\[skillcheck\] ERROR (\d+)")),
)


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _dict(v):
    return v if isinstance(v, dict) else {}


# ---------------------------------------------------------------- Workflow results

def workflow_signals(d):
    out = {}
    phase = d.get("phase")
    if phase == "test" and isinstance(d.get("passed"), bool):
        out["testsPass"] = d["passed"]
    elif phase == "review":
        if d.get("testsPass") is False:
            out["testsPass"] = False
        if _is_int(d.get("unresolvedHigh")):
            out["unresolvedHigh"] = d["unresolvedHigh"]
    elif phase in ("implementation", "implement"):
        if isinstance(d.get("buildOk"), bool):
            out["buildOk"] = d["buildOk"]
    elif "status" in d and "test" in d:          # deliver shape
        test, review, impl = _dict(d.get("test")), _dict(d.get("review")), _dict(d.get("implementation"))
        if isinstance(test.get("passed"), bool):
            out["testsPass"] = test["passed"]
        if _is_int(review.get("unresolvedHigh")):
            out["unresolvedHigh"] = review["unresolvedHigh"]
        if isinstance(impl.get("buildOk"), bool):
            out["buildOk"] = impl["buildOk"]
    elif phase is None and isinstance(d.get("passed"), bool) and (
            _is_int(d.get("total")) or _is_int(d.get("failedCount"))):
        # bare test summary without phase (AC-011-1: {"passed":true,"total":3,"failedCount":0})
        fc = d.get("failedCount")
        out["testsPass"] = d["passed"] and not (_is_int(fc) and fc > 0)
    return out


# ---------------------------------------------------------------- signal recording (shared)

def apply_signals(state, sigs, seq, scope=None):
    """Record sigs ({signal: value}) in state.exitCriteria with seq stamps in state.exitCriteriaSeq (ADR-010), and in
    an agent scope's signals / signalsSeq when scope is a dict. Same block record.py used inline before 0.3.0;
    rg_notify uses it for workflow results (design 2.4(b)). Missing or non-dict containers are (re)created."""
    if not isinstance(state, dict) or not isinstance(sigs, dict) or not sigs:
        return None
    crit = state.get("exitCriteria")
    crit = crit if isinstance(crit, dict) else state.setdefault("exitCriteria", {})
    if not isinstance(crit, dict):
        crit = state["exitCriteria"] = {}
    stamps = state.get("exitCriteriaSeq")
    stamps = stamps if isinstance(stamps, dict) else state.setdefault("exitCriteriaSeq", {})
    if not isinstance(stamps, dict):
        stamps = state["exitCriteriaSeq"] = {}
    if isinstance(scope, dict):
        for k in ("signals", "signalsSeq"):
            if not isinstance(scope.get(k), dict):
                scope[k] = {}
    for k, v in sigs.items():
        crit[k] = v
        stamps[k] = seq
        if isinstance(scope, dict):
            scope["signals"][k] = v
            scope["signalsSeq"][k] = seq
    return None


def _structured(payload):
    if isinstance(payload, dict):
        return payload
    if isinstance(payload, str):
        try:
            d = json.loads(payload)
        except ValueError:
            return None
        return d if isinstance(d, dict) else None
    return None


# ---------------------------------------------------------------- shell commands

def _patterns(cfg, key):
    sig = cfg.get("signals") if isinstance(cfg.get("signals"), dict) else cfg
    raw = sig.get(key) if isinstance(sig, dict) else None
    if not isinstance(raw, list):
        return []
    out = []
    for p in raw[:MAX_COMMAND_PATTERNS]:
        if not isinstance(p, str) or not p or len(p) > MAX_PATTERN_CHARS:
            continue
        try:
            out.append(re.compile(p))
        except re.error:
            continue                              # load_config reports the warning
    return out


def _ui_hit(command, patterns):
    """True when one of the first _MAX_UI_MATCHES matches of a pattern sits in a chain segment without _UI_SKIP.

    The segment runs from the end of the last _SEG_SEP before the match to the start of the first _SEG_SEP after it.
    When that segment holds an odd number of double or single quotes (a separator inside quotes), it is widened to
    the end of the command, so a quoted separator can only make the rule stricter (no signal), never looser.
    The exit code must be the matched run's own: no "||" before the segment, no "!" in front of it, and only "&&"
    separators after it (|| true, ; x, | tee and & would report another command's status)."""
    for rx in patterns:
        n = 0
        for m in rx.finditer(command):
            n += 1
            if n > _MAX_UI_MATCHES:
                break
            lo = 0
            for sep in _SEG_SEP.finditer(command, 0, m.start()):
                lo = sep.end()
            nxt = _SEG_SEP.search(command, m.end())
            hi = nxt.start() if nxt else len(command)
            seg = command[lo:hi]
            if seg.count('"') % 2 or seg.count("'") % 2:
                seg, hi = command[lo:], len(command)
            if "||" in command[:lo] or re.match(r"\s*!", command[lo:m.start()]):
                continue
            if _SEG_SEP.search(command[hi:].replace("&&", "")):
                continue
            if not _UI_SKIP.search(seg):
                return True
    return False


def _shell_signals(event, command, payload, cfg):
    out = {}
    failed = event == FAIL
    if failed:
        text = payload if isinstance(payload, str) else ""
    else:
        text = payload.get("stdout") if isinstance(payload, dict) else payload
        text = text if isinstance(text, str) else ""
    self_test = bool(_SELF_TEST.search(command))
    for name, cmd_rx, out_rx in _SCRIPTS:
        if self_test or not cmd_rx.search(command):
            continue
        hits = out_rx.findall(text)
        if hits:
            out[name] = int(hits[-1]) == 0
        elif failed:
            out[name] = False
    for name, key in (("buildOk", "buildCommands"), ("lintOk", "lintCommands")):
        if any(rx.search(command) for rx in _patterns(cfg, key)):
            out[name] = not failed
    if _ui_hit(command, _patterns(cfg, "uiCommands")):
        out["uiTestsPass"] = not failed
    return out


def extract(tool_name, event, tool_input, payload, cfg, caps):
    """Signals this PostToolUse / PostToolUseFailure event updates (only those keys). payload is tool_response
    for PostToolUse and the error string for PostToolUseFailure. Never raises on malformed input."""
    if event not in (POST, FAIL):
        return {}
    tool_input, cfg, caps = _dict(tool_input), _dict(cfg), _dict(caps)
    if tool_name == "Workflow":
        if event != POST or caps.get("WORKFLOW_RESPONSE_STRUCTURED") is not True:
            return {}
        d = _structured(payload)
        return workflow_signals(d) if d is not None else {}
    if tool_name in SHELL_TOOLS:
        command = tool_input.get("command")
        if not isinstance(command, str) or not command.strip():
            return {}
        return _shell_signals(event, command, payload, cfg)
    return {}


# ---------------------------------------------------------------- units

def _find_unit(units, uid):
    if not isinstance(units, list) or not uid:
        return None
    for u in reversed(units):
        if isinstance(u, dict) and (u.get("unitId") == uid or u.get("agentId") == uid):
            return u
    return None


def unit_from_agent(tool_input, tool_response, hook_input, units, caps, post, now):
    """units[] entry for an Agent/Task or Workflow tool event (design 2.4.4, 2.4.5, 2.13 PARENT_ID_FIELD, P1-2).
    Agent: kind agent, name subagent_type, model, tokensLastRequest = totalTokens (int only), done/failed.
    Workflow: kind workflow, name workflowName; an async_launched receipt gives loopState "launched" with runId/taskId.
    parentId/depth: null unless caps PARENT_ID_FIELD names a hook_input field holding a valid id; depth is then the
    parent unit's depth + 1 (null when the parent is not in units or has no depth)."""
    tool_input, hook_input, caps = _dict(tool_input), _dict(hook_input), _dict(caps)
    resp = _dict(tool_response)
    uid = hook_input.get("tool_use_id")
    uid = uid if isinstance(uid, str) and uid else None
    prev = _find_unit(units, uid)
    started = prev.get("startedAt") if isinstance(prev, dict) and isinstance(prev.get("startedAt"), str) else now

    parent_id, depth = None, None
    field = caps.get("PARENT_ID_FIELD")
    if isinstance(field, str) and field:
        pv = hook_input.get(field)
        if isinstance(pv, str) and _PARENT_ID_RE.match(pv):
            parent_id = pv
            parent = _find_unit(units, pv)
            if isinstance(parent, dict) and _is_int(parent.get("depth")):
                depth = parent["depth"] + 1

    unit = {"unitId": uid, "depth": depth, "parentId": parent_id, "kind": "agent", "name": None, "model": None,
            "tokensLastRequest": None, "loopState": "done" if post else "failed", "startedAt": started,
            "endedAt": now, "exitReason": None if post else "error"}
    if hook_input.get("tool_name") == "Workflow":
        unit["kind"] = "workflow"
        name = resp.get("workflowName")
        if not isinstance(name, str) or not name:
            name = tool_input.get("name") if isinstance(tool_input.get("name"), str) else None
        unit["name"] = name or "workflow"
        if post and resp.get("status") == "async_launched":
            unit["loopState"], unit["endedAt"] = "launched", None
            for k in ("runId", "taskId"):
                if isinstance(resp.get(k), str):
                    unit[k] = resp[k]
    else:
        st = tool_input.get("subagent_type")
        unit["name"] = st if isinstance(st, str) and st else "general-purpose"
        if isinstance(tool_input.get("model"), str) and tool_input["model"]:
            unit["model"] = tool_input["model"]
        if _is_int(resp.get("totalTokens")):
            unit["tokensLastRequest"] = resp["totalTokens"]
    return unit


# ---------------------------------------------------------------- edit fingerprints

def _relpath(path, root):
    """Root-relative path with '/' separators (lexical only, no file system), or "<external>" outside root."""
    win = bool(re.match(r"^[A-Za-z]:", path) or "\\" in path or
               (isinstance(root, str) and (re.match(r"^[A-Za-z]:", root) or "\\" in root)))
    mod = ntpath if win else posixpath
    if not isinstance(root, str) or not root:
        return "<external>" if mod.isabs(path) else mod.normpath(path).replace("\\", "/")
    full = mod.normpath(mod.join(root, path))
    base = mod.normpath(root)
    f, b = mod.normcase(full), mod.normcase(base)
    if f == b:
        return "."
    prefix = b if b.endswith(mod.sep) else b + mod.sep
    if not f.startswith(prefix):
        return "<external>"
    return f[len(prefix):].replace("\\", "/")


def _edit_text(tool_name, ti):
    if tool_name == "Write":
        c = ti.get("content")
        return c if isinstance(c, str) else None
    if tool_name == "Edit":
        old, new = ti.get("old_string"), ti.get("new_string")
        if not isinstance(old, str) or not isinstance(new, str) or old == new:
            return None
        return old + "\0" + new
    if tool_name == "MultiEdit":
        edits = ti.get("edits")
        if not isinstance(edits, list):
            return None
        pairs = [[_dict(e).get("old_string"), _dict(e).get("new_string")] for e in edits]
        if not pairs or all(o == n for o, n in pairs):
            return None
        return json.dumps(pairs, ensure_ascii=False)
    if tool_name == "NotebookEdit":
        src = ti.get("new_source")
        if not isinstance(src, str):
            return None
        return "\0".join([str(ti.get("edit_mode") or ""), str(ti.get("cell_id") or ""), src])
    return None


def _sha1(s):
    return hashlib.sha1(s.encode("utf-8", "surrogatepass")).hexdigest()


def edit_fingerprint(tool_name, tool_input, root):
    """sha1(relpath + NUL + sha1(edit text))[:12], or None when the event changes no content (Edit with
    old_string == new_string, malformed input, non-edit tool). Paths outside root hash as "<external>"."""
    if tool_name not in EDIT_TOOLS:
        return None
    ti = _dict(tool_input)
    path = ti.get("notebook_path") if tool_name == "NotebookEdit" else ti.get("file_path")
    if not isinstance(path, str) or not path:
        return None
    text = _edit_text(tool_name, ti)
    if text is None:
        return None
    return _sha1(_relpath(path, root) + "\0" + _sha1(text))[:12]
