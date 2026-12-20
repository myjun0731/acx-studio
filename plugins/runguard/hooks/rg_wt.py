"""Worktree record and rollback plan (act-prd-phase2c D-2c-10, design 2.3(h)). Pure module: no file, clock or
environment access.

  workspace_of(cwd, root) -> {"kind": "worktree", "rel": str} | None
  rollback_plan(workspace, root, nt) -> [] or two argv lists (git status / git worktree remove)
  on_start(state, x), on_post(state, x): rg_feat "workspace" feature (owned state keys chain, units)

The record is observation only. on_start runs after the chain feature at SubagentStart: when the hook cwd (x["cwd"])
is <root>/.claude/worktrees/<name> or below it, the link chain just wrote for x["agentId"] gets
workspace = {kind, rel}. on_post runs after the chain feature at PostToolUse: for an Agent/Task call, the units whose
unitId is the toolUseId get the link's workspace as {kind, rel, plan}, plan = rollback_plan(workspace, root, nt).
/runguard:rollback only reads and shows that plan (allowed-tools: Read); nothing here runs a command.

The plan discards one worktree directly below <root>/.claude/worktrees and nothing else: no forced removal, no
reset, no clean. A rel that does not match REL_RE (or names "." / "..") gives [].
"""
import ntpath
import posixpath
import re

import rg_scope

REL_RE = r"^\.claude/worktrees/[A-Za-z0-9._-]{1,64}$"

KIND = "worktree"
AGENT_TOOLS = ("Agent", "Task")
_DOTS = (".", "..")
_ABS_NT_RE = re.compile(r"^(?:[A-Za-z]:[\\/]|[\\/])")


def _rel_ok(rel):
    """rel matches REL_RE (read at call time) and its last segment is not "." or ".."."""
    if not isinstance(rel, str) or not rel or "\0" in rel or "\n" in rel:
        return False
    try:
        if re.fullmatch(REL_RE, rel) is None:
            return False
    except re.error:
        return False
    return rel.split("/")[-1] not in _DOTS


def workspace_of(cwd, root):
    """{"kind": "worktree", "rel": ".claude/worktrees/<name>"} when cwd is that worktree or below it, else None."""
    try:
        rel = rg_scope.worktree_rel(cwd, root)
        if rel is None or not _rel_ok(rel):
            return None
        return {"kind": KIND, "rel": rel}
    except Exception:
        return None


def _abs_path(root, rel, nt):
    """<root>/<rel> in the root's flavour (nt: "\\" separators), or None when root is not an absolute path."""
    if not isinstance(root, str) or not root or "\0" in root:
        return None
    if nt:
        if not _ABS_NT_RE.match(root):
            return None
        return ntpath.normpath(ntpath.join(root, rel.replace("/", "\\")))
    if not root.startswith("/"):
        return None
    return posixpath.normpath(posixpath.join(root, rel))


def rollback_plan(workspace, root, nt):
    """[["git", "-C", p, "status", "--porcelain"], ["git", "worktree", "remove", p]] with p = <root>/<rel>,
    or [] when workspace is not a worktree record with a valid rel or root is not absolute. Never raises."""
    try:
        if not isinstance(workspace, dict) or workspace.get("kind") != KIND:
            return []
        rel = workspace.get("rel")
        if not _rel_ok(rel):
            return []
        p = _abs_path(root, rel, bool(nt) or (isinstance(root, str) and rg_scope.is_nt(root)))
        if p is None:
            return []
        return [["git", "-C", p, "status", "--porcelain"], ["git", "worktree", "remove", p]]
    except Exception:
        return []


def _links(state):
    ch = state.get("chain") if isinstance(state, dict) else None
    agents = ch.get("agents") if isinstance(ch, dict) else None
    return agents if isinstance(agents, list) else []


def on_start(state, x):
    """Mark the link chain made for x["agentId"] with the worktree the subagent starts in."""
    agent_id = x.get("agentId")
    if not isinstance(agent_id, str) or not agent_id:
        return None
    ws = workspace_of(x.get("cwd"), x.get("root"))
    if ws is None:
        return None
    for link in reversed(_links(state)):
        if isinstance(link, dict) and link.get("agentId") == agent_id:
            link["workspace"] = ws
            break
    return None


def on_post(state, x):
    """Copy the link's workspace onto the Agent/Task unit together with its rollback plan."""
    if x.get("tool") not in AGENT_TOOLS:
        return None
    uid = x.get("toolUseId")
    if not isinstance(uid, str) or not uid:
        return None
    link = None
    for a in reversed(_links(state)):
        if isinstance(a, dict) and a.get("unitId") == uid:
            link = a
            break
    if link is None:
        return None
    ws = link.get("workspace")
    if not isinstance(ws, dict) or ws.get("kind") != KIND or not _rel_ok(ws.get("rel")):
        return None
    root = x.get("root")
    nt = x.get("nt") if isinstance(x.get("nt"), bool) else (isinstance(root, str) and rg_scope.is_nt(root))
    plan = rollback_plan(ws, root, nt)
    units = state.get("units") if isinstance(state.get("units"), list) else []
    for u in units:
        if isinstance(u, dict) and u.get("unitId") == uid:
            u["workspace"] = {"kind": KIND, "rel": ws["rel"], "plan": [list(a) for a in plan]}
    return None
