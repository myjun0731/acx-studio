export const meta = {
  name: 'codebase-map',
  description: 'Partitions the target into sub-areas, has parallel readers summarize the structure of each area, then an architect integrates them into a single architecture map',
  whenToUse: 'When you need to grasp the structure of a module, feature or repo quickly (onboarding). Pass a path or module as input (args) to limit the scope; with none, the whole repo.',
  phases: [
    { title: 'Partition', detail: 'Split the target into sub-areas' },
    { title: 'Analyze', detail: 'Parallel readers summarize each area\'s structure' },
    { title: 'Integrate', detail: 'Synthesize into an architecture map' },
  ],
}

// wf-result.v1 (docs/prd-ecosystem/schemas/wf-result.v1.schema.json): every top-level return is this object, not a bare string.
// The Markdown body goes in `report` and the session renders it. This workflow writes no file, so written/path/reason stay empty.
// `degraded` lists every step that fell back to a generic agent (arch:architect not installed: via 'regex') or produced nothing
// (used null); a run with entries ends as 'degraded', never as a silent ok.
const degraded = []
function noteDegraded(e) {
  if (!degraded.some((x) => x.slot === e.slot && x.wanted === e.wanted && x.used === e.used)) degraded.push(e)
}
function wfResult(status, report, signals, error) {
  return {
    status: (status === 'ok' && degraded.length) ? 'degraded' : status, artifacts: [], signals: signals || {}, degraded: degraded, error: error || null,
    report: report, written: false, path: null, reason: null, rosterSource: 'builtin',
  }
}

const AREAS_SCHEMA = {
  type: 'object',
  required: ['areas'],
  properties: {
    areas: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string' },
          paths: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
}

const AREA_SCHEMA = {
  type: 'object',
  required: ['name', 'responsibilities'],
  properties: {
    name: { type: 'string' },
    responsibilities: { type: 'string' },
    keyFiles: { type: 'array', items: { type: 'string' } },
    entryPoints: { type: 'array', items: { type: 'string' } },
    dependencies: { type: 'array', items: { type: 'string' } },
  },
}

// arch:architect belongs to the arch plugin, which research does not require: when it is missing or throws, the step runs once
// more on a generic agent with the same prompt (recorded in degraded) instead of ending the whole workflow.
async function architect(slot, prompt, opts) {
  try {
    return await agent(prompt, Object.assign({ agentType: 'arch:architect' }, opts))
  } catch (e) {
    log(`arch:architect unavailable — ${opts.label} falls back to a generic agent`)
    noteDegraded({ slot: slot, wanted: 'arch:architect', used: 'general-purpose', via: 'regex' })
    try {
      return await agent(prompt, Object.assign({}, opts, { label: `${opts.label} (generic)` }))
    } catch (e2) {
      return null
    }
  }
}
const READ_ONLY = 'Read-only task: do not create, modify or delete any file and do not run commands that change state.'

const target = (typeof args === 'string' && args.trim())
  ? args.trim()
  : (args && typeof args === 'object' && args.target) ? String(args.target).trim() : ''

// 1) Partition --------------------------------------------------------------
phase('Partition')
const scopeText = target ? `Target: ${target}` : 'Target: the whole repo'
const parted = await agent(
  `${scopeText}\nPartition the codebase into sub-areas (layers/modules, e.g. controllers, services, mappers/DAOs, domain, configuration, frontend). ` +
    'Return them as areas, each with a name and representative paths. Do not split too finely: at most 8.',
  { schema: AREAS_SCHEMA, model: 'haiku', effort: 'low', label: 'Partition areas' },
)
// A partition agent that died (null) or broke the schema is not "nothing to map": end in error.
if (!parted || !Array.isArray(parted.areas)) {
  return wfResult('error', 'The partition agent returned no result, so no map was made.', { areas: 0 }, 'partition agent returned no area list')
}
let areas = parted.areas
if (areas.length > 8) areas = areas.slice(0, 8)
log(`Partitioned into ${areas.length} areas`)
if (!areas.length) return wfResult('ok', 'No areas found to partition.', { areas: 0 })

// 2) Analyze (parallel readers; barrier: integration needs every area summary) --
phase('Analyze')
const failedAreas = []
const summaries = (await parallel(
  areas.map((ar) => async () => {
    const paths = Array.isArray(ar.paths) ? ar.paths.join(', ') : ''
    const out = await architect('analyze.codemap.area/agent',
      `Read the structure of area "${ar.name}" (${paths}) and summarize it: responsibilities, key files (keyFiles), ` +
        'entry points (entryPoints), dependencies. Apply the codebase-onboarding skill guidance if it is available. ' + READ_ONLY,
      { schema: AREA_SCHEMA, phase: 'Analyze', label: `Analyze:${ar.name}` },
    )
    if (out) return out
    // the area reader produced nothing: keep the area visible as unread and record it (not a summary)
    failedAreas.push(String(ar.name))
    noteDegraded({ slot: 'analyze.codemap.area/agent', wanted: 'arch:architect', used: null, via: 'registry' })
    return { name: ar.name, responsibilities: '(read failed)', readFailed: true }
  }),
)).filter(Boolean)
log(`${summaries.length - failedAreas.length} area summaries, ${failedAreas.length} failed`)

// 3) Integrate --------------------------------------------------------------
phase('Integrate')
const map = await architect('analyze.codemap.integrate/agent',
  'Below are per-area structure summaries (JSON). Integrate them into a single Markdown "architecture map", written in the user\'s language (Korean if unknown). ' +
    'Structure: (1) overall overview (layers, data flow), (2) per-area responsibilities, entry points and dependencies, (3) cross-cutting concerns (authentication, logging, transactions, etc.), (4) notable coupling/risks. ' +
    'Write from an architect\'s perspective. Areas with readFailed were not read: list them as "not analyzed" instead of describing them. ' + READ_ONLY + '\n\n' +
    JSON.stringify(summaries),
  { label: 'Architecture map' },
)
// The report agent occasionally leaks its tool call into the body (`SubagentHandback({message: `…`})` + a trailer — observed in a real run). Keep only the body.
function cleanReport(s) {
  if (typeof s !== 'string') return s
  const m = s.match(/^\s*SubagentHandback\(\{\s*message:\s*`([\s\S]*)`\s*\}\)/)
  return m ? m[1].replace(/\\`/g, '`').trim() : s
}
const report = cleanReport(map)
if (typeof report !== 'string' || !report.trim()) {
  return wfResult('error', 'The report agent returned no body.', { areas: summaries.length, failedAreas: failedAreas.length }, 'report agent returned no body')
}
return wfResult('ok', report, { areas: summaries.length, failedAreas: failedAreas.length })
