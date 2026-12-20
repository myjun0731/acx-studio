'use strict'
// Codex-side analyze and design (M3b; agt init/spec/split/plan absorbed and changed to the act formats) with the quality
// score loop. The session drafts the document from a hand-off (the same format and criteria as the Claude Workflows,
// constants.json "authoring") and scores it against the criteria. When the other model family may be called (design D5
// export rules), its scores replace the self-scores (scoring "cross"); otherwise the self-scores count and the round is
// marked "single". Rounds go on until the target and the per-criterion floor are met, the round limit is reached, or the
// score stops improving; then the stage waits for the user's approval (`acx state approve`), as on the Claude path.
const fs = require('node:fs')
const path = require('node:path')
const { AcxError, readJson } = require('./util.cjs')
const state = require('./state.cjs')
const schema = require('./schema.cjs')

const STEP = { analysis: 'analyze', design: 'design' }
const DOC = { analysis: '01-analysis.md', design: '02-design.md' }

function constants() { return require('./transitions.cjs').constants() }

function quality(st, stage) {
  const C = constants()
  const q = (st.quality && st.quality[stage]) || {}
  const lv = C.quality.levels[q.level] || C.quality.levels[C.quality.default]
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
  return {
    target: Math.max(0, Math.min(100, num(q.target, lv[0]))),
    floor: Math.max(0, Math.min(100, num(q.floor, lv[1]))),
    maxRounds: Math.max(1, Math.min(10, num(q.maxRounds, 5))),
    patience: Math.max(1, num(q.patience, 2)),
    criteria: C.authoring[stage].criteria,
  }
}

// The drafts of this stage since the run (re)entered it: after the last rewind.
function drafts(st, stage) {
  let from = 0
  st.history.forEach((h, i) => { if (h.type === 'rewind') from = i + 1 })
  return st.history.slice(from).filter((h) => h.type === 'draft' && h.stage === stage)
}

function status(st, stage) {
  const Q = quality(st, stage)
  const d = drafts(st, stage)
  const last = d[d.length - 1] || null
  let plateau = false
  if (d.length > Q.patience) {
    const before = Math.max(...d.slice(0, d.length - Q.patience).map((x) => x.score))
    plateau = d.slice(-Q.patience).every((x) => x.score <= before)
  }
  const done = !!last && (last.passed || d.length >= Q.maxRounds || plateau)
  return { round: d.length, last, done, plateau, quality: Q }
}

// The next call of an analysis or design stage: draft (again), or wait for the user's approval.
function next(st, stage) {
  const s = status(st, stage)
  const dir = st.dir
  if (s.done) {
    const why = s.last.passed ? 'target reached' : s.plateau ? 'score stopped improving' : 'round limit reached'
    return { call: 'approve', stage, gate: 'user', score: s.last.score, target: s.quality.target, rounds: s.round, scoring: s.last.scoring, passed: s.last.passed, note: `${why}: show ${dir}/${DOC[stage]} with score ${s.last.score}/${s.quality.target} (${s.last.scoring}) and its open gaps to the user; after the user approves, run acx state approve <slug> --stage ${stage} --score ${s.last.score} --target ${s.quality.target} --rounds ${s.round} --scoring ${s.last.scoring}` }
  }
  const args = { dir, request: st.request, round: s.round + 1, target: s.quality.target, floor: s.quality.floor }
  if (s.last) args.feedback = s.last.gaps
  return { call: STEP[stage], stage, gate: 'user', args, quality: st.quality[stage], note: 'draft and score, then acx resume; the stage ends at the user gate' }
}

const SCORE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['scores'],
  properties: { scores: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['key', 'score', 'gap'], properties: { key: { type: 'string' }, score: { type: 'number' }, gap: { type: 'string' } } } } },
}

function weigh(scores, criteria) {
  let sum = 0; let tot = 0; let min = 100
  const gaps = []
  for (const c of criteria) {
    const s = scores.find((x) => x && x.key === c.key)
    const v = s && Number.isFinite(s.score) ? Math.max(0, Math.min(100, s.score)) : 0
    sum += v * c.weight; tot += c.weight; min = Math.min(min, v)
    if (!s) gaps.push(`${c.key}: not scored`)
    else if (s.gap && String(s.gap).trim()) gaps.push(`${c.key} (${v}): ${String(s.gap).trim()}`)
  }
  return { score: Math.round((sum / tot) * 10) / 10, min, gaps }
}

// Record one drafted round from run/handoff/<step>.result.json (called by acx resume).
function recordRound(root, slug, step, result, o = {}) {
  const st = state.load(root, slug)
  const stage = st.stage
  const dir = state.dirOf(root, slug)
  const errs = schema.validate(schema.load('stage-result.schema.json'), result)
  if (errs.length) throw new AcxError(`step result does not match stage-result.schema.json:\n  ${errs.slice(0, 10).join('\n  ')}`, 2)
  const skillsUsed = require('./usage.cjs').used(result)
  const docPath = path.join(dir, DOC[stage])
  if (!fs.existsSync(docPath) || !fs.readFileSync(docPath, 'utf8').trim()) throw new AcxError(`${st.dir}/${DOC[stage]} is missing or empty: write it, then acx resume`, 2)
  const doc = fs.readFileSync(docPath, 'utf8')
  const problems = []
  if (stage === 'design') {
    const tp = path.join(dir, '02-tasks.json')
    if (!fs.existsSync(tp)) throw new AcxError(`${st.dir}/02-tasks.json is missing: write it with the design, then acx resume`, 2)
    let te
    try { te = schema.validate(schema.load('tasks.schema.json'), readJson(tp)) } catch (e) { te = [e.message] }
    if (te.length) throw new AcxError(`02-tasks.json does not match tasks.schema.json:\n  ${te.slice(0, 10).join('\n  ')}`, 2)
  } else if (!require('./analysis.cjs').parseKeep(doc)) problems.push('section 8 Preservation conditions (KEEP-1 …) is missing: the analysis cannot be approved without it')
  const Q = quality(st, stage)
  const round = drafts(st, stage).length + 1
  fs.mkdirSync(path.join(dir, 'run', 'rounds'), { recursive: true })
  fs.copyFileSync(docPath, path.join(dir, 'run', 'rounds', DOC[stage].replace(/\.md$/, `.r${round}.md`)))
  const self = result.quality && Array.isArray(result.quality.scores) ? result.quality.scores : []
  let scores = self; let scoring = 'single'; let scoringNote = 'self-assessment by the session (no other model family available)'
  const other = require('./roles.cjs').crossAdapter(require('./util.cjs').sessionHost(st, o.host) === 'claude' ? 'claude' : 'codex')
  const items = [{ name: 'request', text: st.request }]
  if (stage === 'design') {
    const ap = path.join(dir, '01-analysis.md')
    if (fs.existsSync(ap)) items.push({ name: '01-analysis.md (approved analysis)', text: fs.readFileSync(ap, 'utf8') })
    items.push({ name: '02-tasks.json', text: fs.readFileSync(path.join(dir, '02-tasks.json'), 'utf8') })
  }
  items.push({ name: `${DOC[stage]} (the document to score)`, text: doc })
  const instructions = `Score the ${stage} document below against each criterion from 0 to 100, strictly (do not be lenient). For each criterion give the key, the score and the gap: what is missing or wrong, concrete enough to fix (empty when nothing is missing). Criteria (key, weight, meaning):\n${Q.criteria.map((c) => `- ${c.key} (${c.weight}): ${c.desc}`).join('\n')}\nAnswer with one JSON object that matches the given schema.`
  const send = o.send || ((r, s2, args) => require('./external.cjs').send(r, s2, args))
  const ext = send(root, st, { slug, step: STEP[stage], purpose: 'score', adapter: other, items, instructions, schema: SCORE_SCHEMA })
  let callId = null
  if (ext.ok) { scores = ext.content.scores; scoring = 'cross'; scoringNote = `scored by ${other}`; callId = ext.callId } else scoringNote = `self-assessment by the session (${ext.reason})`
  if (!scores.length) throw new AcxError('no scores: the result needs quality.scores [{key, score, gap}] for every criterion', 2)
  const w = weigh(scores, Q.criteria)
  const passed = w.score >= Q.target && w.min >= Q.floor && !problems.length
  const entry = { type: 'draft', stage, round, score: w.score, min: w.min, target: Q.target, floor: Q.floor, passed, scoring, scoringNote, gaps: problems.concat(w.gaps).slice(0, 30), callId }
  if (skillsUsed) entry.skillsUsed = skillsUsed
  const after = state.addDraft(root, slug, entry, { host: o.host })
  return { state: after, draft: entry, next: next(after, stage) }
}

module.exports = { quality, drafts, status, next, recordRound, weigh, STEP, DOC, SCORE_SCHEMA }
