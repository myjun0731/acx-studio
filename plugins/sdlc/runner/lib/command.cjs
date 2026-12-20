'use strict'
// Run an approved project command (checkpointCmd, buildCmd, testCmd) after the runguard policy allowed it (design D6).
// "ask" and "deny" are both a refusal here: the runner has no one to ask. The command string is the approved one (state
// approvals); it runs through the platform shell because approved commands are shell command lines.
const { spawnSync } = require('node:child_process')
const guard = require('./guard.cjs')

function run(root, command, o = {}) {
  const g = guard.check(root, command, { shell: o.shell })
  if (g.decision !== 'allow') return { ok: false, refused: true, reason: `${g.decision}: ${g.reason || 'runguard policy'}`, command }
  const started = Date.now()
  const r = spawnSync(command, { cwd: root, shell: true, encoding: 'utf8', timeout: o.timeoutMs || 30 * 60 * 1000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 })
  const tail = (s) => String(s || '').split('\n').slice(-40).join('\n')
  return { ok: !r.error && r.status === 0, exit: r.status, ms: Date.now() - started, command, output: tail(r.stdout) + (r.stderr ? `\n${tail(r.stderr)}` : ''), error: r.error ? r.error.message : null }
}

module.exports = { run }
