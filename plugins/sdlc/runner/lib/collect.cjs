'use strict'
// Test gate, step 1 (design 4.3): the collector is `node --test`.
//  - test count: files and cases are counted directly at baseRef (its files in a temporary folder) and in the working tree; a test that
//    disappeared must be named in the analysis KEEP section (the exception with its reason), else the gate fails.
//  - AC links: every AC of the analysis is linked to a test unit (TC) of run/test-plan.json, and that TC exists as a test whose
//    name holds the TC id. An AC that no automated test can check (the commit's contents, running the test command, a review
//    checklist) may sit under the plan's checks with how and reason instead: it counts as linked, is reported as manual, and
//    at least one AC must still be checked by a test.
//  - fail -> pass: the new and changed test files are put on top of the baseRef files (product code stays at baseRef) and
//    run there: a TC new in this change must fail there (assert, error or load) and pass in the working tree; a TC that already
//    existed at baseRef must pass on both sides (a preserved behaviour).
// The result goes to .sdlc/<slug>/trace.json (trace.schema.json). Every command goes through the runguard policy first.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { spawnSync } = require('node:child_process')
const analysis = require('./analysis.cjs')
const schema = require('./schema.cjs')
const { AcxError, git, readJson, writeJsonAtomic, now } = require('./util.cjs')

const REPORTER = pathToFileURL(path.join(__dirname, 'reporter.mjs')).href
const TIMEOUT_MS = 15 * 60 * 1000
const posix = (p) => p.split(path.sep).join('/')

// Runs node --test in cwd (optionally on given files) and returns the reporter events.
function runNodeTests(cwd, files, o = {}) {
  const dest = path.join(os.tmpdir(), `acx-tests-${process.pid}-${crypto.randomBytes(4).toString('hex')}.jsonl`)
  const env = Object.assign({}, process.env)
  // A nested runner must not believe it is a child of an outer `node --test` (that variable switches its output format).
  delete env.NODE_TEST_CONTEXT
  const args = ['--test', `--test-reporter=${REPORTER}`, `--test-reporter-destination=${dest}`].concat(files || [])
  const t0 = Date.now()
  const r = spawnSync(o.node || process.execPath, args, { cwd, env, encoding: 'utf8', timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  const ms = Date.now() - t0
  let lines = []
  try { lines = fs.readFileSync(dest, 'utf8').split(/\r?\n/).filter(Boolean) } catch { /* no output */ }
  try { fs.rmSync(dest, { force: true }) } catch { /* ignore */ }
  if (r.error) throw new AcxError(`node --test could not run in ${cwd}: ${r.error.message}`)
  const events = []
  for (const l of lines) { try { events.push(JSON.parse(l)) } catch { /* partial line */ } }
  return { events, exit: r.status, ms }
}

// Leaf tests and file-level load failures of one run. Keys are "<file relative to cwd>::<test name>".
function summarize(cwd, run) {
  const tests = new Map()
  const loadFailed = new Set()
  const files = new Set()
  for (const e of run.events) {
    if (e.type !== 'test' || e.skip || e.todo) continue
    const rel = e.file ? posix(path.relative(cwd, e.file)) : '(unknown)'
    // A file that cannot be loaded is reported as one failing test named after the file path (Node 22+).
    if (!e.ok && e.nesting === 0 && posix(e.name) === rel) { loadFailed.add(rel); files.add(rel); continue }
    files.add(rel)
    const kind = e.ok ? null : (e.cause && (e.cause.name === 'AssertionError' || e.cause.code === 'ERR_ASSERTION') ? 'assert' : 'error')
    tests.set(`${rel}::${e.name}`, { file: rel, name: e.name, ok: e.ok, kind })
  }
  return { tests, loadFailed, files }
}

function counts(s) { return { files: s.files.size, cases: s.tests.size } }

function findTc(s, tc, file) {
  const re = new RegExp(`(^|[^A-Za-z0-9-])${tc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^0-9]|$)`)
  const hits = [...s.tests.values()].filter((t) => re.test(t.name) && (!file || t.file === posix(file)))
  return hits
}

// The files of baseRef, written to a temporary folder (no `git worktree`: that writes .git/worktrees, which the Codex
// sandbox does not allow; reading objects needs no write). node_modules is linked in (a directory junction on Windows) so
// the test files load the same dependencies; the link is removed before the folder, and the folder is left in place when
// the link could not be (removing it would follow the link into the real node_modules). The folder is not a git
// repository: a test that runs git sees no repository there.
function writeTree(root, baseRef, dest) {
  const ls = spawnSync('git', ['ls-tree', '-r', '-z', '--full-tree', baseRef], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true })
  if (ls.error || ls.status !== 0) throw new AcxError(`git ls-tree ${baseRef} failed: ${(ls.stderr || (ls.error && ls.error.message) || '').trim()}`)
  const entries = []
  for (const rec of ls.stdout.split('\0').filter(Boolean)) {
    const tab = rec.indexOf('\t')
    const [mode, type, sha] = rec.slice(0, tab).split(' ')
    if (type === 'blob') entries.push({ mode, sha, file: rec.slice(tab + 1) })
  }
  if (!entries.length) return
  const cat = spawnSync('git', ['cat-file', '--batch'], { cwd: root, input: entries.map((e) => e.sha).join('\n') + '\n', maxBuffer: 2 * 1024 * 1024 * 1024, windowsHide: true })
  if (cat.error || cat.status !== 0) throw new AcxError(`git cat-file --batch failed: ${(cat.stderr ? cat.stderr.toString() : (cat.error && cat.error.message) || '').trim()}`)
  const buf = cat.stdout
  let at = 0
  for (const e of entries) {
    const nl = buf.indexOf(10, at)
    const head = buf.slice(at, nl).toString('utf8').split(' ')
    if (head[0] !== e.sha || head[1] !== 'blob') throw new AcxError(`git cat-file: unexpected object for ${e.file}`)
    const size = Number(head[2])
    const body = buf.slice(nl + 1, nl + 1 + size)
    at = nl + 1 + size + 1
    const out = path.join(dest, ...e.file.split('/'))
    if (!path.resolve(out).startsWith(path.resolve(dest) + path.sep)) throw new AcxError(`unsafe path at ${baseRef}: ${e.file}`)
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, body)
    if (e.mode === '100755' && process.platform !== 'win32') fs.chmodSync(out, 0o755)
  }
}

function withBaseWorktree(root, baseRef, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-base-'))
  const link = path.join(tmp, 'node_modules')
  let linked = false
  const warnings = []
  try {
    writeTree(root, baseRef, tmp)
    const nm = path.join(root, 'node_modules')
    if (fs.existsSync(nm) && !fs.existsSync(link)) { fs.symlinkSync(nm, link, 'junction'); linked = true }
    return fn(tmp, warnings)
  } finally {
    let safe = true
    if (linked) {
      try { fs.unlinkSync(link) } catch { try { fs.rmdirSync(link) } catch { safe = false } }
      if (fs.existsSync(link)) safe = false
    }
    if (safe) fs.rmSync(tmp, { recursive: true, force: true })
    else warnings.push(`left the baseRef copy ${tmp} in place: its node_modules link could not be removed (remove the link, then the folder)`)
  }
}

function changedFiles(root, baseRef) {
  const out = new Set()
  const d = git(root, ['diff', '--name-only', baseRef, '--'], { allowFail: true })
  for (const f of (d || '').split(/\r?\n/).filter(Boolean)) out.add(posix(f))
  const u = git(root, ['ls-files', '--others', '--exclude-standard'], { allowFail: true })
  for (const f of (u || '').split(/\r?\n/).filter(Boolean)) out.add(posix(f))
  return out
}

// o.guard(command) -> {decision, reason}; o.plan: test units to store first (from the step result).
function testGate(root, slug, st, o = {}) {
  const dir = path.join(root, '.sdlc', slug)
  const problems = []
  const warnings = []
  const planPath = path.join(dir, 'run', 'test-plan.json')
  if (o.plan) {
    const errs = schema.validate(schema.load('test-plan.schema.json'), o.plan)
    if (errs.length) problems.push(`the step's testPlan does not match test-plan.schema.json: ${errs.slice(0, 3).join('; ')}`)
    else writeJsonAtomic(planPath, o.plan)
  }
  const plan = fs.existsSync(planPath) ? readJson(planPath) : null
  const aFile = analysis.analysisFile(dir, st.revision || 1)
  const aText = fs.existsSync(aFile) ? fs.readFileSync(aFile, 'utf8') : ''
  const acs = analysis.parseAcs(aText)
  const keep = analysis.parseKeep(aText) || []
  const keepText = analysis.keepText(aText)

  const g = o.guard || ((c) => require('./guard.cjs').check(root, c))
  const pol = g('node --test')
  if (pol.decision !== 'allow') {
    return finish(dir, st, { status: 'fail', problems: [`the command policy refused node --test (${pol.decision}: ${pol.reason})`], warnings, acs, keep })
  }

  const head = summarize(root, runNodeTests(root, null, o))
  if (!head.tests.size && !head.loadFailed.size) {
    return finish(dir, st, { status: 'unverified', problems: ['node --test found no test in this repository: traceability unverified (no collector for this test setup yet, design 4.3)'], warnings, acs, keep, headCounts: counts(head) })
  }

  let base, baseLinked, separate
  const changed = changedFiles(root, st.baseRef)
  const units = (plan && Array.isArray(plan.units)) ? plan.units : []
  const carry = [...new Set([...head.files].filter((f) => changed.has(f)).concat(units.map((u) => u.testFile).filter(Boolean).map(posix)))]
    .filter((f) => fs.existsSync(path.join(root, f)))
  withBaseWorktree(root, st.baseRef, (tmp, wt) => {
    base = summarize(tmp, runNodeTests(tmp, null, o))
    const t0 = Date.now()
    for (const f of carry) {
      fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
      fs.copyFileSync(path.join(root, f), path.join(tmp, f))
    }
    baseLinked = carry.length ? summarize(tmp, runNodeTests(tmp, carry, o)) : summarize(tmp, { events: [] })
    separate = { ms: Date.now() - t0, files: carry }
    warnings.push(...wt)
  })

  // 1) test count does not drop
  const before = counts(base)
  const after = counts(head)
  const vanished = [...base.tests.keys()].filter((k) => !head.tests.has(k))
  const unexplained = vanished.filter((k) => !keepText.includes(base.tests.get(k).name))
  if (unexplained.length) problems.push(`tests removed without a KEEP exception (name them with the reason in the analysis preservation conditions): ${unexplained.slice(0, 5).join(', ')}${unexplained.length > 5 ? ' …' : ''}`)
  if (after.cases < before.cases && !vanished.length) problems.push(`test cases dropped from ${before.cases} to ${after.cases}`)
  const vanishedFiles = [...base.files].filter((f) => !head.files.has(f))
  if (vanishedFiles.length && !vanishedFiles.every((f) => keepText.includes(f) || [...base.tests.values()].filter((t) => t.file === f).every((t) => keepText.includes(t.name)))) problems.push(`test files removed without a KEEP exception: ${vanishedFiles.slice(0, 5).join(', ')}`)

  // 2) AC links and 3) fail -> pass
  if (!plan) problems.push('run/test-plan.json is missing: the test step must return testPlan (units with the TC id, the AC ids and the test file)')
  const byAc = new Map(acs.map((a) => [a, []]))
  const f2p = []
  for (const u of units) {
    const hits = findTc(head, u.id, u.testFile)
    const res = { tc: u.id, file: u.testFile || null, head: 'missing', base: 'missing', baseFailure: null, kind: null }
    if (!hits.length) problems.push(`${u.id}: no test named with this id${u.testFile ? ` in ${u.testFile}` : ''}`)
    else {
      res.test = hits[0].name
      res.head = hits.every((h) => h.ok) ? 'pass' : 'fail'
      if (res.head !== 'pass') problems.push(`${u.id}: fails in the working tree`)
      const old = findTc(base, u.id, u.testFile)
      if (old.length) {
        res.kind = 'preserve'
        res.base = old.every((h) => h.ok) ? 'pass' : 'fail'
        if (res.base !== 'pass') problems.push(`${u.id}: existed at baseRef but did not pass there (a preserved behaviour must pass on both sides)`)
      } else {
        res.kind = u.behaviour === 'existing' ? 'preserve' : 'new'
        const there = findTc(baseLinked, u.id, u.testFile)
        const file = posix(u.testFile || hits[0].file)
        if (there.length) {
          res.base = there.every((h) => h.ok) ? 'pass' : 'fail'
          if (res.base === 'fail') res.baseFailure = there.find((h) => !h.ok).kind
        } else if (baseLinked.loadFailed.has(file)) { res.base = 'fail'; res.baseFailure = 'load' }
        if (res.kind === 'new') {
          if (res.base === 'pass') problems.push(`${u.id}: passes at baseRef too (no fail -> pass evidence: the test does not show the change; mark it "behaviour": "existing" if it checks behaviour that already worked)`)
          else if (res.base === 'missing') problems.push(`${u.id}: did not run at baseRef (fail -> pass evidence missing)`)
        } else if (res.base !== 'pass') problems.push(`${u.id}: marked as existing behaviour but does not pass at baseRef`)
      }
      f2p.push({ test: `${u.id} ${res.test}`, beforeFailed: res.base === 'fail', afterPassed: res.head === 'pass' })
    }
    for (const ac of u.ac || []) {
      if (!byAc.has(ac)) { warnings.push(`${u.id} links ${ac}, which is not in the analysis`); byAc.set(ac, []) }
      byAc.get(ac).push(res)
    }
  }
  const manual = new Map()
  for (const c of (plan && Array.isArray(plan.checks)) ? plan.checks : []) {
    if (!c || !Array.isArray(c.ac) || !['review', 'commit', 'manual'].includes(c.how) || String(c.reason || '').trim().length < 10) { problems.push('a test plan check needs ac, how (review, commit or manual) and a reason'); continue }
    for (const ac of c.ac) {
      if (!acs.includes(ac)) { warnings.push(`a ${c.how} check names ${ac}, which is not in the analysis`); continue }
      if (!(byAc.get(ac) || []).length) manual.set(ac, { how: c.how, reason: c.reason })
    }
  }
  for (const [ac, rs] of byAc) if (!rs.length && acs.includes(ac) && !manual.has(ac)) problems.push(`${ac}: no test unit is linked to it`)
  if (acs.length && manual.size === acs.length) problems.push('every AC is under checks: at least one AC must be checked by a test')
  if (manual.size) warnings.push(`ACs checked outside the test suite (the review step confirms them): ${[...manual].map(([ac, m]) => `${ac} (${m.how})`).join(', ')}`)
  const loadOnly = [...byAc].filter(([, rs]) => rs.length && rs.every((r) => r.baseFailure === 'load')).map(([ac]) => ac)
  if (loadOnly.length) warnings.push(`ACs whose fail -> pass evidence is only a load failure at baseRef: ${loadOnly.join(', ')}`)

  if (plan) {
    plan.counts = { before: before.cases, after: after.cases, method: 'node --test (direct count at baseRef and in the working tree)' }
    plan.failToPass = f2p
    writeJsonAtomic(planPath, plan)
  }
  return finish(dir, st, { status: problems.length ? 'fail' : 'pass', problems, warnings, acs, keep, byAc, manual, baseCounts: before, headCounts: after, vanished, separate, loadOnly })
}

function finish(dir, st, r) {
  const reqs = new Map()
  for (const ac of r.acs) {
    const req = `REQ-${ac.split('-')[1]}`
    if (!reqs.has(req)) reqs.set(req, [])
    const rs = (r.byAc && r.byAc.get(ac)) || []
    const status = r.status === 'unverified' ? 'unknown' : (!rs.length && r.manual && r.manual.has(ac)) ? 'manual' : (rs.length && rs.every((x) => x.head === 'pass' && (x.kind === 'preserve' ? x.base === 'pass' : x.base === 'fail')) ? 'met' : 'unmet')
    reqs.get(req).push({ id: ac, tests: rs.map((x) => x.tc), status, results: rs.map((x) => ({ tc: x.tc, test: x.test || null, file: x.file, kind: x.kind, base: x.base, baseFailure: x.baseFailure, head: x.head })) })
  }
  const trace = {
    requirements: [...reqs].map(([id, acceptance]) => ({ id, acceptance })),
    keep: r.keep.map((k) => ({ id: k.id, text: k.text })),
    gate: {
      status: r.status, at: now(), baseRef: st.baseRef, collector: 'node --test',
      problems: r.problems, warnings: r.warnings,
      counts: { base: r.baseCounts || null, head: r.headCounts || null }, vanished: r.vanished || [],
      separateRun: r.separate ? { ms: r.separate.ms, files: r.separate.files } : null,
      loadOnly: r.loadOnly || [],
    },
  }
  const errs = schema.validate(schema.load('trace.schema.json'), trace)
  if (errs.length) throw new AcxError(`internal: trace.json does not match trace.schema.json: ${errs.slice(0, 3).join('; ')}`)
  writeJsonAtomic(path.join(dir, 'trace.json'), trace)
  return trace.gate
}

module.exports = { testGate, runNodeTests, summarize }
