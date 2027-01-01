#!/usr/bin/env node
// Keep the sdlc runner's copies and the Workflow inline constants in step with their sources (design 4.4, D6).
//
//   node scripts/sync_runner.cjs           write
//   node scripts/sync_runner.cjs --check   exit 1 on any difference
//
// 1. schemas/sdlc/*.json -> plugins/sdlc/runner/schemas/ (the installed plugin cannot reach the repository root);
//    also refuses schema keywords the runner's validator does not implement.
// 2. runguard gate closure plugins/runguard/hooks/{gate,rg_core,rg_gate,rg_log,rg_shparse}.py and rg_mask.py -> plugins/sdlc/runner/guard/
// 3. constants.json -> inline constants in plugins/sdlc/workflows (VERIFY_CAP, GENERATED, EXCLUDED_LIST,
//    DEP_PROMPT_FILES in review.js; quality LEVELS in analyze.js and design.js; maxCycles default in deliver.js).
'use strict'
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const CHECK = process.argv.includes('--check')
const RUNNER = path.join(ROOT, 'plugins', 'sdlc', 'runner')
// rg_mask.py: the secret masking applied before any external model call (design D5 "before an external send")
const GUARD_FILES = ['gate.py', 'rg_core.py', 'rg_gate.py', 'rg_log.py', 'rg_shparse.py', 'rg_mask.py']
const problems = []
let wrote = 0

function sync(src, dst) {
  const want = fs.readFileSync(src)
  if (fs.existsSync(dst) && fs.readFileSync(dst).equals(want)) return
  if (CHECK) { problems.push(`DIFF ${path.relative(ROOT, dst)}`); return }
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.writeFileSync(dst, want)
  wrote++
}

function stale(dir, keep) {
  if (!fs.existsSync(dir)) return
  for (const f of fs.readdirSync(dir)) {
    if (keep.includes(f)) continue
    if (CHECK) problems.push(`STALE ${path.relative(ROOT, path.join(dir, f))}`)
    else { fs.rmSync(path.join(dir, f), { recursive: true }); wrote++ }
  }
}

// 1. schemas
const { unknownKeywords } = require(path.join(RUNNER, 'lib', 'schema.cjs'))
const schemaSrc = path.join(ROOT, 'schemas', 'sdlc')
const schemaFiles = fs.readdirSync(schemaSrc).filter((f) => f.endsWith('.json')).sort()
for (const f of schemaFiles) {
  const obj = JSON.parse(fs.readFileSync(path.join(schemaSrc, f), 'utf8'))
  if (f.endsWith('.schema.json')) for (const k of unknownKeywords(obj)) problems.push(`UNSUPPORTED ${f} ${k}`)
  sync(path.join(schemaSrc, f), path.join(RUNNER, 'schemas', f))
}
stale(path.join(RUNNER, 'schemas'), schemaFiles)

// 2. runguard gate closure
const hooks = path.join(ROOT, 'plugins', 'runguard', 'hooks')
for (const f of GUARD_FILES) sync(path.join(hooks, f), path.join(RUNNER, 'guard', f))
stale(path.join(RUNNER, 'guard'), GUARD_FILES.concat(['README.md']))

// 3. inline constants
const C = JSON.parse(fs.readFileSync(path.join(schemaSrc, 'constants.json'), 'utf8'))
const L = C.quality.levels
// Only bundle stage names in the browser, never runner configuration.
const stagesPath = path.join(ROOT, 'apps/studio/src/stages.ts')
const stagesSource = [
  '// Generated from schemas/sdlc/constants.json by sync_runner.cjs',
  'export const timeline = ' + JSON.stringify(C.stages) + ' as const',
  'export const executable = ' + JSON.stringify(C.stages.filter(s => s !== 'done')) + ' as const',
  'export const approvals = [timeline[0],timeline[1]] as const',
  ''
].join('\n')
if (!fs.existsSync(stagesPath) || fs.readFileSync(stagesPath,'utf8').replaceAll('\r\n','\n') !== stagesSource) {
  if (CHECK) problems.push('DIFF Studio stages')
  else { fs.writeFileSync(stagesPath, stagesSource); wrote++ }
}
const levels = `{ standard: [${L.standard.join(', ')}], high: [${L.high.join(', ')}], strict: [${L.strict.join(', ')}] }`
const edits = {
  'review.js': [
    [/^const VERIFY_CAP = \d+$/m, `const VERIFY_CAP = ${C.review.VERIFY_CAP}`],
    [/^const GENERATED = \/.*\/[a-z]*$/m, `const GENERATED = /${C.review.GENERATED}/${C.review.GENERATED_FLAGS}`],
    [/^const EXCLUDED_LIST = \d+$/m, `const EXCLUDED_LIST = ${C.review.EXCLUDED_LIST}`],
    [/^const DEP_PROMPT_FILES = \d+$/m, `const DEP_PROMPT_FILES = ${C.review.DEP_PROMPT_FILES}`],
  ],
  'analyze.js': [[/(const LEVELS = Object\.assign\(Object\.create\(null\), )\{[^}]*\}(\))/, `$1${levels}$2`]],
  'design.js': [[/(const LEVELS = Object\.assign\(Object\.create\(null\), )\{[^}]*\}(\))/, `$1${levels}$2`]],
  'deliver.js': [[/(Number\.isFinite\(A\.maxCycles\) \? A\.maxCycles : )\d+(\)\))/, `$1${C.deliver.maxCycles}$2`]],
}
for (const [file, list] of Object.entries(edits)) {
  const p = path.join(ROOT, 'plugins', 'sdlc', 'workflows', file)
  let text = fs.readFileSync(p, 'utf8')
  const before = text
  for (const [re, rep] of list) {
    if (!re.test(text)) { problems.push(`MISSING ${file}: ${re}`); continue }
    text = text.replace(re, rep)
  }
  if (text !== before) {
    if (CHECK) problems.push(`DIFF ${file}: inline constants differ from schemas/sdlc/constants.json`)
    else { fs.writeFileSync(p, text); wrote++ }
  }
}

for (const p of problems) console.log(p)
console.log(`[sync_runner] ${CHECK ? 'check' : 'write'}: ${problems.length} problems${CHECK ? '' : `, wrote ${wrote}`}`)
process.exit(problems.length ? 1 : 0)
