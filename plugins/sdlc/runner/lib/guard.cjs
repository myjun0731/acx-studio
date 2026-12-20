'use strict'
// Runner command policy (design D6): commands the runner starts (testCmd, buildCmd, checkpointCmd, git, ...) go through
// the same deny/ask rules as the runguard PreToolUse gate. The gate modules are copied from plugins/runguard/hooks into
// runner/guard/ by scripts/sync_runner.cjs. Fail-closed: no Python, a crash or unreadable output is a deny.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { gitPath } = require('./util.cjs')

const GATE = path.join(__dirname, '..', 'guard', 'gate.py')

// Python for the gate: the absolute path `acx doctor --record` stored in .git/acx/env.json (the Codex sandbox has no
// Python on PATH, M1 finding), else ACX_PYTHON, else the run-py.sh order on PATH.
function pythonCommand(root) {
  try {
    const env = JSON.parse(fs.readFileSync(gitPath(root, 'acx/env.json'), 'utf8'))
    if (env && typeof env.python === 'string' && fs.existsSync(env.python)) return [env.python]
  } catch { /* fall through */ }
  if (process.env.ACX_PYTHON && fs.existsSync(process.env.ACX_PYTHON)) return [process.env.ACX_PYTHON]
  for (const c of [['python3'], ['python'], ['py', '-3']]) {
    const r = spawnSync(c[0], c.slice(1).concat(['-c', 'import sys;print(sys.version_info[0])']), { encoding: 'utf8', timeout: 10000, windowsHide: true })
    if (r.status === 0 && r.stdout.trim() === '3') return c
  }
  return null
}

function check(root, command, opts = {}) {
  if (typeof command !== 'string' || !command.trim()) return { decision: 'deny', reason: 'empty command' }
  if (/[\r\n]/.test(command)) return { decision: 'deny', reason: 'a command with a line break is refused (act rule)' }
  if (!fs.existsSync(GATE)) return { decision: 'deny', reason: `runguard gate not bundled (${GATE})` }
  const py = pythonCommand(root)
  if (!py) return { decision: 'deny', reason: 'no Python 3 for the command gate (fail-closed); run acx doctor --record' }
  const env = Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' })
  // The runner always applies the policy: the runguard off switches are for the interactive hook only.
  delete env.RUNGUARD
  delete env.RUNGUARD_GATE
  const input = JSON.stringify({ tool_name: opts.shell === 'pwsh' ? 'PowerShell' : 'Bash', tool_input: { command }, cwd: root, permission_mode: 'default', hook_event_name: 'PreToolUse' })
  const r = spawnSync(py[0], py.slice(1).concat([GATE]), { cwd: root, input, encoding: 'utf8', timeout: 30000, env, windowsHide: true })
  if (r.error || r.status !== 0) return { decision: 'deny', reason: `command gate failed to run: ${(r.error && r.error.message) || (r.stderr || '').trim().slice(0, 200)}` }
  const out = (r.stdout || '').trim()
  if (!out) return { decision: 'allow', reason: null }
  try {
    const h = JSON.parse(out.split(/\r?\n/).pop()).hookSpecificOutput
    if (h && (h.permissionDecision === 'deny' || h.permissionDecision === 'ask')) return { decision: h.permissionDecision, reason: h.permissionDecisionReason }
  } catch { /* unreadable */ }
  return { decision: 'deny', reason: 'unreadable gate output (fail-closed)' }
}

module.exports = { check, pythonCommand, GATE }
