'use strict'
// Merge after validating base settings. A profile can narrow capability, never grant it.
const { AcxError } = require('./util.cjs')
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const object = o => o !== null && typeof o === 'object' && !Array.isArray(o)
const allowed = ['budget', 'limit', 'policy', 'roles', 'crossReview']
function resolve(raw, requested, check) {
  const base = check(raw)
  const profiles = raw?.profiles ?? {}
  const selected = requested ?? raw?.defaultProfile
  const problem = msg => base.problems.push('profiles: ' + msg)
  if (raw && own(raw, 'profiles') && !object(raw.profiles)) problem('expected an object')
  const valid = name => typeof name === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(name) && own(profiles, name)
  if (raw && own(raw, 'defaultProfile') && !valid(raw.defaultProfile)) problem('unknown defaultProfile')
  if (selected !== undefined && !valid(selected)) problem('unknown profile')
  if (base.problems.length) return base
  let resolved = base.settings
  for (const [name, overlay] of Object.entries(profiles)) {
    if (!valid(name) || !object(overlay) || Object.keys(overlay).some(k => !allowed.includes(k))) {
      problem(name + ': invalid profile or unsupported field')
      continue
    }
    const b = base.settings
    const next = { ...b, ...overlay }
    for (const k of ['policy', 'roles', 'crossReview']) {
      if (own(overlay, k) && !object(overlay[k])) problem(name + ': invalid ' + k)
      next[k] = { ...b[k], ...overlay[k] }
    }
    for (const k of ['budget', 'limit']) if (next[k] > b[k]) problem(name + ': cannot raise ' + k)
    for (const k of Object.keys(overlay.policy || {})) {
      if (!['totalUSD', 'perCallUSD', 'maxPromptBytes'].includes(k) ||
          (k !== 'maxPromptBytes' && !own(b.policy, k)) || next.policy[k] > b.policy[k]) problem(name + ': cannot grant or raise ' + k)
    }
    if (next.crossReview.allowExternal && !b.crossReview.allowExternal) problem(name + ': cannot grant export')
    if (next.crossReview.enabled !== b.crossReview.enabled) problem(name + ': cannot change review requirement')
    for (const [role, adapter] of Object.entries(next.roles)) {
      if (adapter !== 'session' && adapter !== b.roles[role]) problem(name + ': cannot change external adapter')
    }
    const result = check(next)
    for (const err of result.problems) problem(name + ': ' + err)
    if (selected === name) resolved = result.settings
  }
  return { ...base, settings: resolved, profile: selected || null }
}

function verify(snapshot, settings) {
  for (const k of ['policy', 'roles', 'crossReview', 'budget', 'limit']) {
    if (!require('node:util').isDeepStrictEqual(snapshot[k], settings[k])) {
      throw new AcxError('profile settings differ from the saved snapshot (' + k +
        '). Restore the original profile or start a new run with a different slug.', 2)
    }
  }
}
module.exports = { resolve, verify }
