"""Runtime capability constants observed by the 1a-0 spike (Claude Code CLI 2.1.331).

Values change shipped defaults and documentation wording only. Tests pin caps explicitly.
"""

# Q-01
SUBAGENT_BLOCK_SUPPORTED = True
# Q-01, Q-02, Q-15
BLOCK_MODE_SHIPPABLE = True
# Q-12
PARENT_ID_FIELD = None
# Q-09
PLUGIN_ONFAILURE = True
# Q-02
WORKFLOW_AGENTS_FIRE_HOOKS = True
# Q-13
BASH_FAILURE_EVENT = "PostToolUseFailure"
# Q-14
WORKFLOW_RESPONSE_STRUCTURED = False
# Q-05
TOOLS_OMITTED_INCLUDES_AGENT = True
# Q-11
STOP_HOOKS_COMBINE = "any_block_continues"
# Q-15
TURN_BOUNDARY = "prompt"
# Q-16
RESUME_KEEPS_SESSION_ID = True
# Q-17
WORKTREE_INHERITS_PROJECT_DIR = True
# Q-02 (out-Q02:10): a background workflow's result arrives in the <task-notification> prompt
WORKFLOW_RESULT_IN_NOTIFICATION = True
# S2-02: PreCompact stdout reaches the compact summary; conservative False until the spike says otherwise
PRECOMPACT_STDOUT = True  # S2-02 favorable (CLI 2.1.331): the sentinel reached the compact summary
# S2-13: edit tool PreToolUse carries agent_id for subagents only (and it equals the SubagentStart agent_id).
# With False, claims owners are per session ("main:<sid12>"); with True a subagent edit is owned by its agent_id.
EDIT_PRE_AGENT_ID = True  # S2-13 favorable (CLI 2.1.331): subagent Write Pre had the SubagentStart agent_id, main had none

# Phase 3 observations (act-prd-phase3 W0). They are not in _NAMES yet: the Phase 3 spike verdict rows in
# DECISIONS.md are added by the integration task, and as_dict() is checked against the "Spike results" table.
# S3-01: a StopFailure hook fires on an API error turn. True = favorable, False = unfavorable,
# None = unrunnable or deferred. With R19 tolerant the StopFailure entry is registered (switch "stopfail").
STOPFAILURE_FIRES = True  # S3-01 favorable, R19 tolerant (CLI 2.1.322 and 2.1.331)
# S3-02: a signal that tells an unattended run from an interactive one. None = deferred-conservative: no automatic
# detection; freeze.strict is set by the user only.
ENTRYPOINT_SIGNAL = None

_NAMES = (
    "SUBAGENT_BLOCK_SUPPORTED",
    "BLOCK_MODE_SHIPPABLE",
    "PARENT_ID_FIELD",
    "PLUGIN_ONFAILURE",
    "WORKFLOW_AGENTS_FIRE_HOOKS",
    "BASH_FAILURE_EVENT",
    "WORKFLOW_RESPONSE_STRUCTURED",
    "TOOLS_OMITTED_INCLUDES_AGENT",
    "STOP_HOOKS_COMBINE",
    "TURN_BOUNDARY",
    "RESUME_KEEPS_SESSION_ID",
    "WORKTREE_INHERITS_PROJECT_DIR",
    "WORKFLOW_RESULT_IN_NOTIFICATION",
    "PRECOMPACT_STDOUT",
    "EDIT_PRE_AGENT_ID",
)


def as_dict():
    """Return all caps as a plain dict."""
    g = globals()
    return {name: g[name] for name in _NAMES}
