export const meta = {
  name: 'impact-analysis',
  description: 'Sweeps the change scope from four angles (calls, data, UI, modules) to find and verify the affected areas, then combines them into a regression test plan',
  whenToUse: 'When estimating where a change ripples to and which regressions to run. Pass a PR, branch, path or symbol as input (args) to limit the scope; with none, the working tree changes.',
  phases: [
    { title: 'Collect', detail: 'Identify changed symbols, files and tables' },
    { title: 'Impact', detail: 'Parallel sweep from the call, data, UI and module angles' },
    { title: 'Verify', detail: 'Adversarially verify the impact items' },
    { title: 'Plan', detail: 'Synthesize into a regression test plan' },
  ],
}

// wf-result.v1 (docs/prd-ecosystem/schemas/wf-result.v1.schema.json): every top-level return is this object, not a bare string.
// The Markdown body goes in `report` and the session renders it. This workflow writes no file, so written/path/reason stay empty.
// `degraded` lists the sweep angles that produced nothing (agent died or broke the schema): status 'degraded', never a silent ok.
const degraded = []
function wfResult(status, report, signals, error) {
  return {
    status: (status === 'ok' && degraded.length) ? 'degraded' : status, artifacts: [], signals: signals || {}, degraded: degraded, error: error || null,
    report: report, written: false, path: null, reason: null, rosterSource: 'builtin',
  }
}

const CHANGES_SCHEMA = {
  type: 'object',
  required: ['changes'],
  properties: {
    changes: {
      type: 'array',
      items: {
        type: 'object',
        required: ['path'],
        properties: {
          path: { type: 'string' },
          kind: { type: 'string' },
          symbols: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
}

const IMPACT_SCHEMA = {
  type: 'object',
  required: ['impacted'],
  properties: {
    impacted: {
      type: 'array',
      items: {
        type: 'object',
        required: ['area', 'reason'],
        properties: {
          area: { type: 'string' },
          file: { type: 'string' },
          reason: { type: 'string' },
          risk: { type: 'string', enum: ['high', 'medium', 'low'] },
        },
      },
    },
  },
}

const VERDICT_SCHEMA = {
  type: 'object',
  required: ['real'],
  // unreadable: the file could not be opened, so no verdict was possible — kept as 'unverified', distinct from real=false (false positive)
  properties: { real: { type: 'boolean' }, unreadable: { type: 'boolean' }, reason: { type: 'string' } },
}

const target = (typeof args === 'string' && args.trim())
  ? args.trim()
  : (args && typeof args === 'object' && args.target) ? String(args.target).trim() : ''

// 1) Collect ----------------------------------------------------------------
phase('Collect')
const scope = target
  ? `Target: ${target} — for a PR or branch, look at the diff in that range; for a path or symbol, look at that change.`
  : 'Target: the current working tree changes (git diff HEAD).'
const collected = await agent(
  `${scope}\nIdentify the changed symbols (classes, methods, endpoints), files, and tables/columns that may be affected, and return them as changes.`,
  { schema: CHANGES_SCHEMA, model: 'haiku', effort: 'low', label: 'Identify changes' },
)
// A collect agent that died (null) or broke the schema is not "no changes": end in error so the regression scope is not read as empty.
if (!collected || !Array.isArray(collected.changes)) {
  return wfResult('error', 'The change-collection agent returned no result, so the impact could not be analyzed.', { changes: 0, impacted: [] }, 'collect agent returned no change list')
}
const changes = collected.changes
log(`Identified ${changes.length} changes`)
if (!changes.length) return wfResult('ok', 'There are no changes.', { changes: 0, impacted: [] })
const changesJson = JSON.stringify(changes)

// Multimodal sweep angles
const ANGLES = [
  { key: 'caller', ask: 'find the upstream code that calls or references the changed symbols, via reverse references. Apply the change-impact skill guidance if available' },
  { key: 'data', ask: 'find the mappers/SQL/entities that reference the changed tables, columns or queries (all 5 dialects). Apply the mybatis-patterns skill guidance if available' },
  { key: 'ui', ask: 'find the screens and click paths that actually execute the change. Apply the click-path-audit skill guidance if available' },
  { key: 'module', ask: 'find dependencies and ripple effects that cross module or layer boundaries. Apply the module-regression skill guidance if available' },
]

// 2) Impact (multimodal sweep; barrier: dedupe after merging everything) ------
phase('Impact')
const failedAngles = []
const sweeps = await parallel(
  ANGLES.map((a) => async () => {
    let out = null
    try {
      out = await agent(
        `For the change list below, find the affected areas from this angle: ${a.ask}.\n` +
          `Return them as impacted, each item with area, file, reason and risk; return an empty array if there are none. ` +
          'Read-only task: do not create, modify or delete any file and do not run commands that change state.\n' +
          `Changes: ${changesJson}`,
        { schema: IMPACT_SCHEMA, phase: 'Impact', label: `Sweep:${a.key}` },
      )
    } catch (e) {
      out = null
    }
    if (!out || !Array.isArray(out.impacted)) {
      // a missed angle = a missed regression scope: record it instead of treating it as "no impact"
      failedAngles.push(a.key)
      degraded.push({ slot: `impact.${a.key}/agent`, wanted: 'general-purpose', used: null, via: 'registry' })
      return []
    }
    const items = out.impacted
    return items.map((it) => Object.assign({ angle: a.key }, it))
  }),
)
// Dedupe (by area+file)
const seen = {}
const merged = []
sweeps.filter(Boolean).flat().forEach((it) => {
  const k = (it.area || '') + '|' + (it.file || '')
  if (!seen[k]) { seen[k] = true; merged.push(it) }
})
log(`${merged.length} impact candidates (deduplicated)`)

// 3) Verify -----------------------------------------------------------------
phase('Verify')
const confirmed = (await parallel(
  merged.map((it) => async () => {
    let v = null
    try {
      v = await agent(
        `${scope}\n` +
          'Try to refute the following "is affected" claim. If it is not actually affected by the change, or the evidence is weak, answer real=false. ' +
          'However, if you could not find or open the file and so could not reach a verdict at all, answer unreadable=true instead of real (distinct from a false-positive verdict).\n' +
          `Area: ${it.area}\nFile: ${it.file || ''}\nAngle: ${it.angle}\nEvidence: ${it.reason}`,
        { schema: VERDICT_SCHEMA, model: 'sonnet', effort: 'low', phase: 'Verify', label: `Verify:${it.area}` },
      )
    } catch (e) {
      v = null // a verifier that throws is the same as one that returned nothing
    }
    // A failed verification agent (null or thrown) or a file-read failure is not discarded but kept as 'unverified' (a missed impact = a missed regression)
    if (!v) return Object.assign({}, it, { verifyNote: '⚠ verifier agent failed — unverified' })
    if (v.unreadable) return Object.assign({}, it, { verifyNote: '⚠ verifier could not open the file — unverified' })
    return v.real ? it : null
  }),
)).filter(Boolean)
log(`${confirmed.length} confirmed impacts`)

// 4) Plan -------------------------------------------------------------------
phase('Plan')
const plan = await agent(
  'Below are the confirmed impact areas of the change (JSON). Applying the module-regression skill guidance if available, write a Markdown "regression test plan" in the user\'s language (Korean if unknown). ' +
    'Structure: (1) impact summary (highest risk first, by angle), (2) retest targets (modules, screens, queries) and priorities, (3) recommended regression scope. If there is no impact, state that explicitly. ' +
    'Items with a verifyNote are impacts that did not pass adversarial verification: do not drop them; mark them separately as "unverified impacts" and include them in the retest targets.\n' +
    (failedAngles.length ? `The sweep from these angles failed, so the impact list is incomplete; say so at the top and widen the regression scope for them: ${failedAngles.join(', ')}\n` : '') + '\n' +
    JSON.stringify(confirmed),
  { model: 'sonnet', label: 'Regression plan' },
)
// The report agent occasionally leaks its tool call into the body (`SubagentHandback({message: `…`})` + a trailer — observed in a real run). Keep only the body.
function cleanReport(s) {
  if (typeof s !== 'string') return s
  const m = s.match(/^\s*SubagentHandback\(\{\s*message:\s*`([\s\S]*)`\s*\}\)/)
  return m ? m[1].replace(/\\`/g, '`').trim() : s
}
const report = cleanReport(plan)
if (typeof report !== 'string' || !report.trim()) {
  return wfResult('error', 'The report agent returned no body.', { changes: changes.length, candidates: merged.length, confirmed: confirmed.length, impacted: confirmed, failedAngles: failedAngles.length }, 'report agent returned no body')
}
return wfResult('ok', report, { changes: changes.length, candidates: merged.length, confirmed: confirmed.length, impacted: confirmed, failedAngles: failedAngles.length })
