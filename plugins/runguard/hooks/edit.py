"""runguard PreToolUse(Edit|Write|MultiEdit|NotebookEdit) entry point: `edit.py check` (act-prd-phase2c design 2.3(k),
D-2c-08). Fail-open.

stdin: hook input JSON. stdout: empty, or one PreToolUse permission decision (deny | ask) whose reason is
"[runguard] <rule id> <fixed label>" (same shape as gate.py), without any path text. Exit status is always 0.

Steps
  1. RUNGUARD=off, or RUNGUARD_FREEZE=off together with RUNGUARD_CLAIMS=off, ends the hook before any runguard module
     is imported.
  2. The hook input (read in full, whatever its size) must name an edit tool and a file path (tool_input.file_path or
     notebook_path: a string of at most MAX_PATH characters without NUL); otherwise the hook ends.
  3. Nothing happens unless the act directory carries the runguard marker; the hook never creates it.
  4. Config (warnings: one ConfigWarning line per key), switches and freeze = rg_core.read_freeze(act).
  5. No freeze and the claims switch off: the hook ends without importing a feature module.
  6. res = rg_feat.decide("edit", x). deny / ask with a fixed template is the stdout line; a rule without a template
     gives no output. When the target reaches through a symbolic link or junction (or an 8.3 short name, or a Win32
     device prefix) to another place, x carries the resolved path (mapped onto the hook's root spelling), so freeze
     judges where the write really lands and claims key the real file; freeze is asked about the lexical path as
     well and the stronger of the two decisions stands (a link inside a frozen path cannot reach .act or a path
     outside the freeze). Resolution reads the file system (realpath) only while a freeze or claims is on.
     claims.json is locked with store.lockTimeoutMs (the session lock budget) instead of a fixed 200 ms.
  7. claim_conflict emits become one rg_store.commit (base event PreToolUse, action claim_conflict); a failure there
     does not change the decision.
  8. One "<ts> edit <Code>" line per res["errors"] code, one notice line per claims notice code.
Any internal exception leaves stdout empty, writes one "<ts> edit <ExceptionName>" line when the act directory is
known, and exits 0.
"""
import json
import ntpath
import os
import posixpath
import re
import sys
import time

HOOK = "edit"
MODES = ("check",)
EVENT_BY_MODE = {"check": "PreToolUse"}
EDIT_TOOLS = ("Edit", "Write", "MultiEdit", "NotebookEdit")
PATH_KEYS = ("file_path", "notebook_path")
MAX_PATH = 4096
MAX_EMITS = 4
EMIT_ACTIONS = ("claim_conflict",)
_AGENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")  # same character set as record.py
_DRIVE_RE = re.compile(r"^[A-Za-z]:")
_DEVICE_RE = re.compile(r"^[\\/]{2}[?.][\\/](?=[A-Za-z]:([\\/]|$))")   # \\?\C:  \\.\C:  (drive form only)
_GITBASH_RE = re.compile(r"^/([A-Za-z])(?:/(.*))?$", re.S)                 # /c/x -> C:\x (Git Bash)
_RANK = {None: 0, "ask": 1, "deny": 2}

_ctx = {"act": None, "now": None}   # act directory once known, for the top-level error log line


def _now():
    t = time.time()
    return t, time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + ".%03dZ" % int((t % 1) * 1000)


def _off(env, name):
    v = env.get(name)
    return isinstance(v, str) and v.strip().lower() == "off"


def _fast_off(env):
    """Step 1: environment only."""
    return _off(env, "RUNGUARD") or (_off(env, "RUNGUARD_FREEZE") and _off(env, "RUNGUARD_CLAIMS"))


def _edit_path(rg_core, tool_input):
    if not isinstance(tool_input, dict):
        return None
    for k in PATH_KEYS:
        p = rg_core.valid_path_str(tool_input.get(k), MAX_PATH)
        if p is not None:
            return p
    return None


def _is_nt(p):
    """Same rule as rg_scope.is_nt: a backslash anywhere or a leading drive letter."""
    return "\\" in p or _DRIVE_RE.match(p) is not None


def _base(cwd, root, nt):
    """The hook cwd when it is root or below it (lexically), otherwise root."""
    if cwd is None or not root:
        return root
    try:
        mod = ntpath if nt or _is_nt(cwd) else posixpath
        c = mod.normcase(mod.normpath(cwd))
        r = mod.normcase(mod.normpath(root))
        if not mod.isabs(c):
            return root
        prefix = r if r.endswith(mod.sep) else r + mod.sep
        return cwd if c == r or c.startswith(prefix) else root
    except (TypeError, ValueError):
        return root


def _resolved(path, base, root, nt):
    """The edit target with symbolic links, junctions and 8.3 short names resolved (os.path.realpath), placed under
    root's own spelling when it lands below the real root; None when it names the same place as the lexical path,
    when the root flavour is not this OS's, or on any error."""
    try:
        if bool(nt) != (os.name == "nt"):
            return None
        p = path
        if nt:
            p = _DEVICE_RE.sub("", p)
            m = _GITBASH_RE.match(p)
            if m:
                p = m.group(1) + ":\\" + (m.group(2) or "")
        lex = os.path.normpath(os.path.join(base, p))
        real = os.path.realpath(lex)
        real_root = os.path.realpath(root)
        try:
            rel = os.path.relpath(real, real_root)
        except ValueError:
            rel = None
        if rel is not None and rel != os.pardir and not rel.startswith(os.pardir + os.sep):
            out = os.path.normpath(root if rel == os.curdir else os.path.join(root, rel))
        else:
            out = real
        if os.path.normcase(out) == os.path.normcase(os.path.normpath(lex)):
            return None
        return out
    except Exception:
        return None


def _emit(decision, reason):
    out = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": decision,
                                  "permissionDecisionReason": reason}}
    sys.stdout.write(json.dumps(out) + "\n")
    sys.stdout.flush()


def _commit_conflicts(rg_core, rg_log, act, cfg, hook_input, sid, agent_id, tool, now, emits):
    """Step 7: one commit; the first emit is the base event, the rest ride along as extra lines."""
    if not emits:
        return
    if sid is None:
        rg_log.notice(act, HOOK, "NoSessionId", now)
        return
    import rg_events
    import rg_store
    prompt_id = rg_events.prompt_id(hook_input)
    events = [rg_events.build("PreToolUse", sid, agent_id, tool, now, prompt_id, action=a, summary=s, kind=HOOK)
              for a, s in emits]
    extra = [(e["action"], e["summary"]) for e in events[1:]]
    ctx = {"event": "PreToolUse", "source": None, "session_id": sid, "pid": os.getpid(), "hook": HOOK}
    rg_store.commit(act, cfg, ctx, events[0], None, now, extra or None)


def _run(raw, env):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import rg_core
    import rg_log

    epoch, now = _now()
    _ctx["now"] = now
    hook_input = rg_core.parse_stdin(raw)
    if hook_input is None:
        return
    tool = rg_core.get_typed(hook_input, "tool_name", str)
    if tool not in EDIT_TOOLS:
        return
    path = _edit_path(rg_core, rg_core.get_typed(hook_input, "tool_input", dict))
    if path is None:
        return

    root = rg_core.project_root(hook_input, env, os.getcwd())
    act, _warn = rg_core.resolve_act_dir(root, env)
    if rg_core.act_state(act) != "owned":
        return
    _ctx["act"] = act
    cfg, keys, sha = rg_core.load_config(act, env, rg_core.home_dir(env))
    if keys:
        rg_log.config_warn(act, HOOK, keys, sha, now)
    sw = rg_core.switches(env)
    freeze = rg_core.read_freeze(act) if sw.get("freeze") else None
    if freeze is None and not sw.get("claims"):
        return

    import rg_caps
    import rg_feat
    sid = rg_core.valid_path_str(rg_core.get_typed(hook_input, "session_id", str), 1024)
    agent_id = rg_core.get_typed(hook_input, "agent_id", str)
    agent_id = agent_id if agent_id and _AGENT_ID_RE.fullmatch(agent_id) else None
    nt = _is_nt(root)
    emits, notices = [], []

    def emit(action, summary=None):
        if action in EMIT_ACTIONS and len(emits) < MAX_EMITS:
            emits.append((action, summary if isinstance(summary, str) else action))

    lock_ms = rg_core.get_typed(cfg.get("store") if isinstance(cfg, dict) else None, "lockTimeoutMs", int) or 3000

    def claims_io(mutate):
        import rg_store
        res = rg_store.update_doc(act, "claims.json", mutate, now, timeout_ms=lock_ms)
        code = res.get("notice") if isinstance(res, dict) else None
        if isinstance(code, str):
            notices.append(code)
        return res

    cwd = rg_core.valid_path_str(hook_input.get("cwd"), MAX_PATH)
    base = _base(cwd, root, nt)
    real = _resolved(path, base, root, nt)
    x = rg_feat.make_x("edit", now=now, nowEpoch=epoch, cfg=cfg, caps=rg_caps.as_dict(), switches=sw, root=root,
                       act=act, nt=nt, tool=tool, path=real or path, base=base,
                       agentId=agent_id, sessionId=sid, freeze=freeze, emit=emit, claimsIO=claims_io, cwd=cwd)
    res = rg_feat.decide("edit", x)
    if real is not None and freeze is not None and res.get("decision") != "deny":
        # the lexical path is judged too (freeze only: claims are off for this second ask, so nothing is claimed
        # twice); a lexical deny/ask (act directory, short name, outside freeze) stands
        lex = rg_feat.decide("edit", dict(x, path=path, switches=dict(sw, claims=False)))
        d = lex.get("decision")
        if d in ("deny", "ask") and _RANK[d] > _RANK[res.get("decision")]:
            res["decision"], res["rule"] = d, lex.get("rule")
        res["errors"] = list(res.get("errors") or []) + list(lex.get("errors") or [])

    try:
        _commit_conflicts(rg_core, rg_log, act, cfg, hook_input, sid, agent_id, tool, now, emits)
    except Exception as e:  # the decision stands even when the conflict event cannot be recorded
        rg_log.error(act, HOOK, type(e).__name__, now)
    for code in res.get("errors") or []:
        rg_log.error(act, HOOK, code, now)
    for code in notices:
        rg_log.notice(act, HOOK, code, now)

    decision, rule = res.get("decision"), res.get("rule")
    if decision not in ("deny", "ask") or not isinstance(rule, str):
        return
    label = rg_core.TEMPLATES.get(rule)
    if not isinstance(label, str) or not label:
        return
    _emit(decision, "[runguard] %s %s" % (rule, label))


def main():
    try:
        try:
            sys.stdout.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
        env = os.environ
        if _fast_off(env):
            return 0
        mode = sys.argv[1] if len(sys.argv) > 1 else ""
        if mode not in MODES:
            return 0
        # The whole input is read: a Write with a large content field must still be judged (review-16 sec.13; a size
        # cut-off here let any edit over 1 MiB, freeze.json included, pass silently).
        raw = sys.stdin.buffer.read()
        _run(raw, env)
    except BaseException as e:
        try:
            if _ctx["act"] is not None:
                import rg_log
                rg_log.error(_ctx["act"], HOOK, type(e).__name__, _ctx["now"] or _now()[1])
        except BaseException:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
