'use strict'
const { AcxError } = require('./util.cjs')

function used(result) {
  const skills = result?.skillsUsed
  if (skills === undefined) return undefined
  if (!Array.isArray(skills) || skills.length > 64 ||
      skills.some(s => typeof s !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}(:[a-z0-9][a-z0-9_-]{0,63})?$/.test(s))) {
    throw new AcxError('skillsUsed must contain at most 64 skill names', 2)
  }
  return [...new Set(skills)]
}

function summarize(history) {
  const groups = new Map()
  const seen = new Set()
  let unreported = 0
  for (const h of history) {
    if (h.type === 'rewind') seen.clear()
    if (!['draft', 'step'].includes(h.type)) continue
    const step = h.step || h.stage
    const retry = seen.has(step)
    seen.add(step)
    if (!Array.isArray(h.skillsUsed)) { unreported++; continue }
    const success = h.type === 'draft' ? h.passed : h.status === 'ok' &&
      !['implement.retry', 'implement.blocked', 'review.recycle', 'review.exhausted', 'test.env'].includes(h.transition) &&
      !h.failed?.length && !h.recoveryConflict && (!h.gate || h.gate === 'pass')
    for (const skill of new Set(h.skillsUsed)) {
      if (!groups.has(skill)) groups.set(skill, { skill, uses: 0, retries: 0, successes: 0, steps: {} })
      const group = groups.get(skill)
      group.uses++
      group.steps[step] = (group.steps[step] || 0) + 1
      if (retry) group.retries++
      if (success) group.successes++
      group.successRate = group.successes / group.uses
    }
  }
  return { source: 'reported', unreported, skills: [...groups.values()] }
}
module.exports = { used, summarize }
