export const meta = {
  name: 'test-coverage-boost',
  description: 'Finds units with test gaps, generates one new test file per source file covering its gap units (existing files are not modified), runs the build once at the end to verify, and reports the results and remaining gaps',
  whenToUse: 'When boosting coverage in bulk for a module that lacks tests. Pass a path or module as input (args) to limit the scope; with none, the changed units in the working tree. ⚠️ Creates new test files in the repo (review before committing).',
  phases: [
    { title: 'Gap scan', detail: 'Identify units with no or insufficient tests' },
    { title: 'Generate', detail: 'Create one new test file per source file for its gap units (existing ones untouched)' },
    { title: 'Verify', detail: 'Run the build and tests once' },
    { title: 'Report', detail: 'Report generated files, build result and remaining gaps' },
  ],
}

const GAPS_SCHEMA = {
  type: 'object',
  required: ['gaps'],
  properties: {
    gaps: {
      type: 'array',
      items: {
        type: 'object',
        required: ['path', 'unit'],
        properties: {
          path: { type: 'string' },
          unit: { type: 'string' },
          why: { type: 'string' },
        },
      },
    },
  },
}

const GEN_SCHEMA = {
  type: 'object',
  required: ['unit', 'wrote'],
  properties: {
    unit: { type: 'string' },
    testFile: { type: 'string' },
    wrote: { type: 'boolean' },
    summary: { type: 'string' },
  },
}

const target = (typeof args === 'string' && args.trim())
  ? args.trim()
  : (args && typeof args === 'object' && args.target) ? String(args.target).trim() : ''

// 1) Gap scan -----------------------------------------------------------------
phase('Gap scan')
const scope = target
  ? `Target: ${target}`
  : 'Target: the units included in the current working tree changes (git diff HEAD).'
const found = await agent(
  `${scope}\nIdentify units (classes, methods, mappers) that have no or insufficient tests and return them as gaps (path, unit, why). ` +
    'Exclude anything already well tested. Refer to the test-coverage approach.',
  { schema: GAPS_SCHEMA, model: 'haiku', effort: 'low', label: 'Gap scan' },
)
// A gap-scan agent that died (null) or broke the schema is not "no gaps": end in error before anything is written.
if (!found || !Array.isArray(found.gaps)) {
  return { status: 'error', artifacts: [], signals: { gaps: 0, generated: 0, wrote: 0, testFiles: [] }, degraded: [], error: 'gap scan agent returned no gap list', report: '', generated: [] }
}
const gaps = found.gaps
log(`${gaps.length} test gaps`)
const NO_GAPS = 'No test gaps to fill.'
if (!gaps.length) return { status: 'ok', artifacts: [], signals: { gaps: 0, generated: 0, wrote: 0, testFiles: [] }, degraded: [], error: null, report: NO_GAPS, generated: [], note: NO_GAPS }

// `degraded` records the steps that did not run as asked ({slot, wanted, used, via}); entries make the status 'degraded'.
const degraded = []

// 2) Generate (a new test file per source file; the build is not run) ----------
// Gaps are grouped by the file they point at: several units of one class (UserService.create, UserService.delete) go to ONE
// writer, so two parallel writers never race for the same new test file (UserServiceTest) and overwrite each other.
phase('Generate')
const normPath = (p) => String(p == null ? '' : p).replace(/\\/g, '/').replace(/^\.\//, '').trim()
const byFile = new Map()
for (const g of gaps) {
  if (!g || typeof g !== 'object') continue
  const k = normPath(g.path) || String(g.unit || '?')
  if (!byFile.has(k)) byFile.set(k, { path: normPath(g.path), units: [] })
  byFile.get(k).units.push(g)
}
const groups = Array.from(byFile.values())
const failedGenerate = []
// signals.generated counts writer results (one per source file); generatedUnits counts the gap units those writers covered
let generatedUnits = 0
const generated = (await parallel(
  groups.map((grp) => async () => {
    const names = grp.units.map((g) => String(g.unit))
    const label = `Generate:${names[0]}${names.length > 1 ? ` (+${names.length - 1})` : ''}`
    let out = null
    try {
      out = await agent(
        `Write tests for ${names.length > 1 ? 'these units' : 'unit'} ${names.join(', ')} (${grp.path}). Rules: ` +
          '(1) Do not modify existing files; create one "new test file" for these units at an appropriate path (do not overwrite a file another writer may have created). ' +
          '(2) Include boundary values and representative combinations, without overdoing it. Apply the springboot-tdd, test-driven-development and pypict skill guidance if available. ' +
          '(3) Do not run the build/tests (they are run once at the end). ' +
          'Return unit (the unit names), wrote (whether a file was created), testFile (created path) and summary.',
        { agentType: 'qa:test-automator', schema: GEN_SCHEMA, phase: 'Generate', label: label },
      )
    } catch (e) {
      out = null
    }
    if (!out) {
      failedGenerate.push(names.join(', '))
      return null
    }
    generatedUnits += names.length
    return out
  }),
)).filter(Boolean)
if (failedGenerate.length) degraded.push({ slot: 'test.coverage.writer/agent', wanted: 'qa:test-automator', used: null, via: 'registry' })
const wrote = generated.filter((x) => x && x.wrote)
log(`Created ${wrote.length} test files for ${gaps.length} gaps in ${groups.length} source files`)

// 3) Verify (build + tests once; skipped when nothing was created) -------------
// A generic, language-neutral run: no build-fixing agent (one with edit tools would "fix" production code or build files, which
// this workflow promises not to touch). The verifier only runs and reports; failures to run are recorded, never thrown.
phase('Verify')
let build = 'No new test files were created, so the build and tests were skipped.'
if (wrote.length) {
  let out = null
  try {
    out = await agent(
      'New test files were just created. Detect the project build tool and test runner (Maven/Gradle, npm/pnpm, pytest, go test, cargo, dotnet, etc.), run the tests once and summarize the result: ' +
        'pass/fail counts, the new tests that failed and why (including compile errors), and suggested fixes. ' +
        'Only run and report: do not create, modify or delete any file (production code, build files and the new tests stay as they are); write suggested fixes in the summary instead.\n' +
        'Created files: ' + JSON.stringify(wrote.map((x) => ({ unit: x.unit, testFile: x.testFile }))),
      { label: 'Build and test' },
    )
  } catch (e) {
    out = null
  }
  if (typeof out === 'string' && out.trim()) {
    build = out
  } else {
    build = 'The build/test run did not return a result: the new tests are unverified.'
    degraded.push({ slot: 'test.coverage.verify/agent', wanted: 'general-purpose', used: null, via: 'registry' })
  }
}

// 4) Report -------------------------------------------------------------------
phase('Report')
const report = await agent(
  'Using the material below, write a Markdown "test boost report" in the user\'s language (Korean if unknown). ' +
    'Structure: (1) generation summary (units, files), (2) build and test results, (3) failures and follow-up actions, (4) remaining gaps (found but not generated) and a recommendation to re-run.\n\n' +
    'Gaps found: ' + JSON.stringify(gaps) + '\nGeneration results: ' + JSON.stringify(generated) +
    (failedGenerate.length ? '\nGeneration failed (no writer result) for: ' + JSON.stringify(failedGenerate) : '') + '\nBuild result:\n' + String(build),
  { model: 'sonnet', label: 'Report' },
)
// The report agent occasionally leaks its tool call into the body (`SubagentHandback({message: `…`})` + a trailer — observed in a real run). Keep only the body.
function cleanReport(s) {
  if (typeof s !== 'string') return s
  const m = s.match(/^\s*SubagentHandback\(\{\s*message:\s*`([\s\S]*)`\s*\}\)/)
  return m ? m[1].replace(/\\`/g, '`').trim() : s
}
// Top-level return is a wf-result.v1 object (AC-018-2): the Markdown body goes into the report field, never a bare string.
const body = cleanReport(report)
const ok = typeof body === 'string' && body.trim() !== ''
return {
  status: !ok ? 'error' : degraded.length ? 'degraded' : 'ok',
  artifacts: [],
  signals: { gaps: gaps.length, generated: generated.length, generatedUnits: generatedUnits, wrote: wrote.length, failedGenerate: failedGenerate.length, testFiles: wrote.map((x) => x.testFile).filter(Boolean) },
  degraded: degraded,
  error: ok ? null : 'report agent returned no result',
  report: ok ? body : '',
}
