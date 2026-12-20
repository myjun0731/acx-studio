export const meta = {
  name: 'design-approaches',
  description: 'Generates N approaches to a design problem from different angles, has a judging panel score them per criterion, then synthesizes a design (+ decision record) centered on the best approach while grafting in the strengths of the others',
  whenToUse: 'When comparing and settling the design for a new feature, refactor or architecture decision (SDLC design stage). Pass a design brief as input (args): what to design, goals, constraints. The input is a description of the design problem, not code.',
  phases: [
    { title: 'Approaches', detail: 'Generate N approaches from different angles' },
    { title: 'Judging', detail: 'Judging panel scores per criterion' },
    { title: 'Synthesis', detail: 'Best approach + grafted strengths design' },
  ],
}

// wf-result.v1 (docs/prd-ecosystem/schemas/wf-result.v1.schema.json): every top-level return is this object, not a bare string.
// The Markdown body goes in `report` and the session renders it. This workflow writes no file, so written/path/reason stay empty.
// `degraded` lists the steps that did not run as asked (a judge that produced nothing, a synthesis that fell back to a generic
// agent); entries make an ok run 'degraded'.
const degraded = []
function wfResult(status, report, signals, error) {
  return {
    status: (status === 'ok' && degraded.length) ? 'degraded' : status, artifacts: [], signals: signals || {}, degraded: degraded, error: error || null,
    report: report, written: false, path: null, reason: null, rosterSource: 'builtin',
  }
}

const APPROACH_SCHEMA = {
  type: 'object',
  required: ['name', 'summary'],
  properties: {
    name: { type: 'string' },
    summary: { type: 'string' },
    design: { type: 'string' },
    tradeoffs: { type: 'string' },
    risks: { type: 'string' },
  },
}

// Score one approach on every lens at once (batched from one call per lens to one call per approach)
const SCORES_SCHEMA = {
  type: 'object',
  required: ['scores'],
  properties: {
    scores: {
      type: 'array',
      items: {
        type: 'object',
        required: ['lens', 'score'],
        properties: {
          lens: { type: 'string' },
          score: { type: 'integer', minimum: 1, maximum: 5 },
          rationale: { type: 'string' },
        },
      },
    },
  },
}

const brief = (typeof args === 'string' && args.trim())
  ? args.trim()
  : (args && typeof args === 'object' && args.brief) ? String(args.brief).trim() : ''
if (!brief) return wfResult('error', 'Pass a design brief as args (what to design, goals, constraints).', {}, 'missing design brief')

// Generation angles (independent approaches from different perspectives)
const ANGLES = [
  { key: 'mvp', ask: 'MVP/simplicity first — the smallest design that delivers value fastest' },
  { key: 'scale', ask: 'scalability/maintainability first — a design robust to growth and change (consider hexagonal and contract-first)' },
  { key: 'risk', ask: 'minimal risk first — a design that is easy to roll back and isolates failures' },
]

// 1) Generate approaches ----------------------------------------------------
phase('Approaches')
const approaches = (await parallel(
  ANGLES.map((a) => async () => {
    const out = await agent(
      `Design brief:\n${brief}\n\nDesign a solution to the problem above from the perspective "${a.ask}". ` +
        'Apply the api-design, hexagonal-architecture, contract-first and architecture-decision-records skill guidance if available. ' +
        'Return name, summary, design (the core design), tradeoffs and risks.',
      { agentType: 'arch:architect', schema: APPROACH_SCHEMA, phase: 'Approaches', label: `Approach:${a.key}` },
    )
    return out ? Object.assign({ angle: a.key }, out) : null
  }),
)).filter(Boolean)
log(`Generated ${approaches.length} approaches`)
if (!approaches.length) return wfResult('error', 'Could not generate any approaches.', { approaches: 0 }, 'no approaches generated')

// 2) Judging panel (score each approach through several lenses) -------------
const LENSES = [
  { key: 'fit', ask: 'fit to requirements, completeness' },
  { key: 'simplicity', ask: 'simplicity, implementation difficulty' },
  { key: 'scale_maint', ask: 'scalability, maintainability' },
  { key: 'risk', ask: 'risk, ease of rollback' },
]

phase('Judging')
// Scoring is a judgment task mapping the 4 given lenses to 1-5 points, so it is routed to sonnet.
// (In smoke runs haiku hallucinated lenses (e.g. 'smoke_probe') or returned empty results in 2 of 3 runs, distorting the ranking → unsuitable)
// The 4 lenses are batched into one call per approach (one call per lens → 12→3); hallucinated lenses are excluded from aggregation.
const lensKeys = {}
LENSES.forEach((l) => { lensKeys[l.key] = true })
const lensList = LENSES.map((l) => `- ${l.key}: ${l.ask}`).join('\n')
const judgedRaw = await parallel(
  approaches.map((ap) => async () => {
    const out = await agent(
      `Design brief:\n${brief}\n\nApproach "${ap.name}":\n${ap.design || ap.summary}\n\n` +
        `Score this approach 1-5 on each of the ${LENSES.length} criteria below and give your rationale. These are the only criteria; ` +
        `the lens value must be exactly one of the keys below — do not invent new criteria:\n${lensList}\n\n` +
        `For each criterion return { lens (one of the keys above), score (integer 1-5), rationale } in a scores array (${LENSES.length} entries).`,
      { schema: SCORES_SCHEMA, model: 'sonnet', effort: 'low', phase: 'Judging', label: `Judge:${ap.angle}` },
    )
    if (!out || !Array.isArray(out.scores)) return { approach: ap, total: null, scored: 0, judgeFailed: true }
    // Fair aggregation: only known lens keys count (hallucinated lenses are dropped), only the first score per lens counts, every
    // score is clamped to the 1-5 scale, and a lens the judge did not score counts as the lowest score (1) — so a judge that
    // scores one lens 5 cannot outrank an approach scored on all four. The mean over all lenses is the total.
    const byLens = Object.create(null)
    for (const sc of out.scores) {
      if (!sc || !lensKeys[sc.lens] || typeof sc.score !== 'number' || !isFinite(sc.score)) continue
      if (sc.lens in byLens) continue
      byLens[sc.lens] = Math.min(5, Math.max(1, Math.round(sc.score)))
    }
    const scored = Object.keys(byLens).length
    const total = LENSES.reduce((sum, l) => sum + ((l.key in byLens) ? byLens[l.key] : 1), 0) / LENSES.length
    return { approach: ap, total: total, scored: scored, incomplete: scored < LENSES.length }
  }),
)
// A judge that threw leaves null in parallel(); the approach stays in the ranking (last, total null) instead of crashing the run.
const judged = judgedRaw.map((j, i) => j || { approach: approaches[i], total: null, scored: 0, judgeFailed: true })
const judgeFailed = judged.filter((j) => j.judgeFailed).length
if (judgeFailed) degraded.push({ slot: 'design.judge/agent', wanted: 'general-purpose', used: null, via: 'registry' })
judged.sort((a, b) => ((b.total == null) ? -1 : b.total) - ((a.total == null) ? -1 : a.total))
const ranked = judged.map((j) => ({ name: j.approach.name, angle: j.approach.angle, total: j.total, scored: j.scored, incomplete: !!(j.incomplete || j.judgeFailed) }))
log(`Judging done — best approach: ${ranked.length ? ranked[0].name : '-'}`)

// 3) Synthesis ----------------------------------------------------------------
phase('Synthesis')
const synthPrompt =
  'Below are the design brief, the generated approaches and the judging scores (JSON). From an architecture-decision-records perspective, write a Markdown "design proposal" in the user\'s language (Korean if unknown). ' +
    'Structure: (1) recommended design (centered on the top-scoring approach) and rationale, (2) good ideas to graft in from the other approaches, (3) tradeoffs, risks and mitigations, (4) decision record (context, alternatives, decision, consequences). ' +
    'A ranking entry with incomplete=true was not scored on every lens (or its judge failed, total null): say so where it matters for the decision.\n\n' +
    'Brief: ' + brief + '\nApproaches: ' + JSON.stringify(approaches) + '\nRanking: ' + JSON.stringify(ranked)
let doc = null
try {
  doc = await agent(synthPrompt, { agentType: 'arch:architect', label: 'Design synthesis' })
} catch (e) {
  // the synthesis agent failed to start (e.g. agent type unavailable): one generic retry with the same prompt, recorded in degraded
  log('arch:architect unavailable for the synthesis — falling back to a generic agent')
  degraded.push({ slot: 'design.synthesis/agent', wanted: 'arch:architect', used: 'general-purpose', via: 'regex' })
  try {
    doc = await agent(synthPrompt, { label: 'Design synthesis (generic)' })
  } catch (e2) {
    doc = null
  }
}
// The report agent occasionally leaks its tool call into the body (`SubagentHandback({message: `…`})` + a trailer — observed in a real run). Keep only the body.
function cleanReport(s) {
  if (typeof s !== 'string') return s
  const m = s.match(/^\s*SubagentHandback\(\{\s*message:\s*`([\s\S]*)`\s*\}\)/)
  return m ? m[1].replace(/\\`/g, '`').trim() : s
}
const report = cleanReport(doc)
if (typeof report !== 'string' || !report.trim()) {
  return wfResult('error', 'The report agent returned no body.', { approaches: approaches.length, ranking: ranked, judgeFailed: judgeFailed }, 'report agent returned no body')
}
return wfResult('ok', report, { approaches: approaches.length, ranking: ranked, judgeFailed: judgeFailed })
