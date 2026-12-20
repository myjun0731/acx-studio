'use strict'
// Role -> adapter assignment (design D5, table "role -> adapter default (v0.12)"). The runner is the verifier (it runs the
// test commands itself); every other role defaults to the current host session. A role configured to an external adapter
// (claude-cli, codex-cli) is used only when config.externalCheck allows it; otherwise the role falls back to the session
// and the reason is recorded, never silently.
const config = require('./config.cjs')

const ROLE_FOR_STEP = { analyze: 'author', design: 'author', implement: 'implementer', test: 'author', review: 'reviewer', report: 'manager' }
const DEFAULTS = { manager: 'session', author: 'session', implementer: 'session', verifier: 'runner', reviewer: 'session' }

// The other model of a cross review: a Codex session asks Claude, a Claude session asks GPT (design D5 decision 2026-12-13).
function crossAdapter(host) { return host === 'claude' ? 'codex-cli' : 'claude-cli' }

function assign(root, st, step) {
  const role = ROLE_FOR_STEP[step]
  if (!role) return null
  const roles = (st.config && st.config.roles) || {}
  const host = require('./util.cjs').sessionHost(st) // the session running this step, not the one that started the run
  const requested = roles[role] || DEFAULTS[role]
  const out = { role, adapter: requested, requested }
  if (requested !== 'session' && require('./adapters.cjs').FAMILY[requested] === (host === 'claude' ? 'claude' : 'gpt')) {
    // the session itself is that model: calling its CLI would be a second session of the same family, not a different executor
    out.adapter = 'session'; out.fallback = [`${requested} is the session's own model family (${host}); the session does it`]
  } else if (requested !== 'session') {
    const ext = config.externalCheck(root, st, requested)
    if (ext.sandboxed) out.sandboxed = ext.missing[0] // run/resume stops there: the same command, outside the sandbox
    else if (!ext.allowed) { out.adapter = 'session'; out.fallback = ext.missing }
  }
  if (step === 'review') {
    const cr = (st.config && st.config.crossReview) || { enabled: true }
    if (cr.enabled === false) out.review = { mode: 'single', reason: 'cross review turned off (crossReview.enabled false)' }
    else {
      const other = crossAdapter(host === 'claude' ? 'claude' : 'codex')
      const ext = config.externalCheck(root, st, other)
      out.review = ext.allowed || ext.sandboxed ? { mode: 'cross', with: other } : { mode: 'single', reason: `cross review not possible: ${ext.missing[0]}`, with: other }
    }
  }
  return out
}

// The one line shown per run while cross review cannot run (design D5 fallback rules).
function reviewNote(a) {
  if (!a || !a.review || a.review.mode !== 'single') return null
  return `single review (${a.review.reason})`
}

module.exports = { assign, reviewNote, ROLE_FOR_STEP, DEFAULTS, crossAdapter }
