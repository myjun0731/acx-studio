'use strict'
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync, execFileSync } = require('node:child_process')
const lib = path.resolve(__dirname, '../../plugins/sdlc/runner/lib')
const state = require(path.join(lib, 'state.cjs'))
const ledger = require(path.join(lib, 'ledger.cjs'))
const { guarded, recoveryStatus } = require(path.join(lib, 'execution.cjs'))

function repo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-recovery-status-'))
  t.after(() => fs.rmSync(root, { force: true, recursive: true }))
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-qm', 'base'], { cwd: root })
  return root
}

// Every file under the repository (including .git) with its content hash: proves the diagnosis writes nothing.
function tree(root) {
  const out = {}
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else out[path.relative(root, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
    }
  }
  walk(root)
  return out
}

function readOnly(root, slug) {
  const before = tree(root)
  const r = recoveryStatus(root, slug)
  assert.deepEqual(tree(root), before, 'recoveryStatus must not change any file')
  assert.equal(r.readOnly, true)
  assert.doesNotThrow(() => JSON.stringify(r))
  return r
}

function deadPid() {
  const r = spawnSync(process.execPath, ['-e', ''])
  assert.equal(r.status, 0)
  return r.pid
}

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const claimFile = (root, slug, rev = 1) => path.join(state.dirOf(root, slug), `.execution-r${rev}.json`)

function writeClaim(root, slug, extra) {
  const st = state.load(root, slug)
  const body = { action: 'run', pid: deadPid(), at: new Date(Date.now() - 1000).toISOString(), revision: st.revision, stage: st.stage, hash: sha(state.stateFile(root, slug)), ...extra }
  for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k]
  fs.writeFileSync(claimFile(root, slug, st.revision), JSON.stringify(body))
  return body
}

test('no claim: clear verdict and no writes', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  const r = readOnly(root, 's')
  assert.equal(r.schema, 'acx.sdlc.recovery/1')
  assert.equal(r.verdict, 'clear')
  assert.equal(r.claim.status, 'none')
  assert.equal(r.claim.file, '.sdlc/s/.execution-r1.json')
  assert.equal(r.state.valid, true)
  assert.equal(r.state.revision, 1)
  assert.equal(r.state.hash, sha(state.stateFile(root, 's')))
  assert.equal(r.sideEffectsSinceClaim, null)
  assert.deepEqual([r.jobs.total, r.calls.total, r.calls.pending.length], [0, 0, 0])
  assert.match(r.guidance.join('\n'), /acx next s/)
})

test('a live claim is reported as active in the executing phase and stays untouched', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  guarded(root, 's', 'run', () => {
    const body = JSON.parse(fs.readFileSync(claimFile(root, 's'), 'utf8'))
    assert.equal(body.phase, 'executing')
    assert.equal(typeof body.executingAt, 'string')
    const r = readOnly(root, 's')
    assert.equal(r.verdict, 'active')
    assert.equal(r.claim.status, 'live')
    assert.equal(r.claim.phase, 'executing')
    assert.equal(r.claim.pid, process.pid)
    assert.equal(r.claim.stateChangedSinceClaim, false)
    assert.match(r.guidance.join('\n'), /Wait for it to finish/)
    assert.doesNotMatch(r.guidance.join('\n'), /rewind s --to/)
  })
  assert.equal(fs.existsSync(claimFile(root, 's')), false)
})

test('guarded keeps its failure safety: verification failure leaves no claim and no marker', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  fs.writeFileSync(path.join(state.dirOf(root, 's'), '01-analysis.md'), '# a\n## 8. Preservation conditions\n- KEEP-1: x\n')
  state.approve(root, 's', { stage: 'analysis' })
  fs.appendFileSync(path.join(state.dirOf(root, 's'), '01-analysis.md'), 'changed\n')
  let ran = false
  assert.throws(() => guarded(root, 's', 'run', () => { ran = true }), /verification failed/)
  assert.equal(ran, false)
  assert.deepEqual(fs.readdirSync(state.dirOf(root, 's')).filter(f => f.startsWith('.execution-r')), [])
  assert.equal(recoveryStatus(root, 's').verdict, 'clear')
})

test('a process killed after an external call and a partial write is interrupted while executing', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  const child = spawnSync(process.execPath, ['-e', `
    const p = require('node:path')
    const lib = process.argv[1]
    const root = process.cwd()
    require(p.join(lib, 'execution.cjs')).guarded(root, 's', 'run', () => {
      const ledger = require(p.join(lib, 'ledger.cjs'))
      const r = ledger.reserve(root, { slug: 's', step: 'implement', policy: { totalUSD: 2, perCallUSD: 1 } })
      ledger.complete(root, r, { ok: true, usd: 0.1 })
      require('node:fs').writeFileSync('partial.txt', 'first')
      process.exit(91)
    })`, lib], { cwd: root })
  assert.equal(child.status, 91, child.stderr.toString())
  const r = readOnly(root, 's')
  assert.equal(r.verdict, 'interrupted')
  assert.equal(r.claim.status, 'dead')
  assert.equal(r.claim.phase, 'executing')
  assert.equal(r.claim.pid, child.pid)
  assert.equal(r.claim.malformed, false)
  assert.equal(r.calls.sinceClaim.length, 1)
  assert.equal(r.calls.pending.length, 0)
  assert.equal(r.calls.ledgerOk, true)
  assert.equal(r.sideEffectsSinceClaim, true)
  const g = r.guidance.join('\n')
  assert.match(g, /acx calls s/)
  assert.match(g, /acx state rewind s --to design/)
  assert.match(g, /not removed automatically/)
  // the diagnosis never unlocks: the claim and the partial file remain, and execution is still refused
  assert.equal(fs.existsSync(claimFile(root, 's')), true)
  assert.equal(fs.readFileSync(path.join(root, 'partial.txt'), 'utf8'), 'first')
  assert.throws(() => guarded(root, 's', 'run', () => assert.fail()), /interrupted execution/)
  state.rewind(root, 's', { to: 'analysis', reason: 'diagnosed' })
  const after = readOnly(root, 's')
  assert.equal(after.verdict, 'clear')
  assert.equal(after.state.revision, 2)
  assert.deepEqual(after.otherClaims, [])
})

test('a dead claim stopped during validation without evidence needs no rollback', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  writeClaim(root, 's', { phase: 'validation' })
  const r = readOnly(root, 's')
  assert.equal(r.verdict, 'interrupted-validation')
  assert.equal(r.claim.phase, 'validation')
  assert.equal(r.claim.stateChangedSinceClaim, false)
  assert.equal(r.sideEffectsSinceClaim, false)
  const g = r.guidance.join('\n')
  assert.match(g, /No rollback is needed/)
  assert.doesNotMatch(g, /acx job rollback/)
  assert.equal(fs.existsSync(claimFile(root, 's')), true)
})

test('validation claim with a state change, a job and a pending call is not treated as clean', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  writeClaim(root, 's', { phase: 'validation', hash: '0'.repeat(64) })
  const jobs = path.join(root, '.git/acx/jobs/job-1')
  fs.mkdirSync(jobs, { recursive: true })
  fs.writeFileSync(path.join(jobs, 'manifest.json'), JSON.stringify({ jobId: 'job-1', slug: 's', task: 'T1', at: new Date().toISOString(), files: [{ path: 'a', before: null, after: 'x' }] }))
  fs.mkdirSync(path.join(root, '.git/acx/jobs/other'), { recursive: true })
  fs.writeFileSync(path.join(root, '.git/acx/jobs/other/manifest.json'), JSON.stringify({ jobId: 'other', slug: 'x', at: new Date().toISOString(), files: [] }))
  ledger.reserve(root, { slug: 's', step: 'review', adapter: 'fixture', policy: { totalUSD: 2, perCallUSD: 1 } })
  const r = readOnly(root, 's')
  assert.equal(r.verdict, 'interrupted')
  assert.equal(r.claim.stateChangedSinceClaim, true)
  assert.deepEqual(r.jobs.sinceClaim, ['job-1'])
  assert.equal(r.jobs.total, 1)
  assert.equal(r.jobs.notRolledBack, 1)
  assert.equal(r.calls.pending.length, 1)
  assert.equal(r.calls.pending[0].stale, false)
  assert.equal(r.calls.pending[0].adapter, 'fixture')
  const g = r.guidance.join('\n')
  assert.match(g, /acx job rollback s <jobId>/)
  assert.match(g, /state\.json changed after the claim/)
  assert.match(g, /reserved without a result/)
})

test('a claim without a phase (older format) and a dead owner is treated as possibly executing', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  writeClaim(root, 's', {})
  const r = readOnly(root, 's')
  assert.equal(r.claim.phase, 'unknown')
  assert.equal(r.verdict, 'interrupted')
  assert.match(r.guidance.join('\n'), /possibly executing/)
})

test('malformed claims are unknown, never unlocked, and do not throw', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  const file = claimFile(root, 's')
  for (const [text, problem] of [
    ['{"action":"ru', /not complete JSON/],
    ['[]', /not a JSON object/],
    [JSON.stringify({ action: 'run', pid: 'x', at: new Date().toISOString(), revision: 1, phase: 'executing' }), /invalid pid/],
    [JSON.stringify({ action: 'run', pid: -5, at: new Date().toISOString(), revision: 1 }), /invalid pid/],
    ['x'.repeat(70 * 1024), /larger than/],
  ]) {
    fs.writeFileSync(file, text)
    const r = readOnly(root, 's')
    assert.equal(r.claim.status, 'unknown')
    assert.equal(r.claim.malformed, true)
    assert.equal(r.verdict, 'unknown')
    assert.match(r.claim.problems.join('\n'), problem)
    assert.match(r.guidance.join('\n'), /malformed/)
    assert.equal(fs.readFileSync(file, 'utf8'), text)
  }
  fs.rmSync(file)
  fs.mkdirSync(file)
  const dir = readOnly(root, 's')
  assert.equal(dir.claim.malformed, true)
  assert.match(dir.claim.problems.join('\n'), /not a regular file/)
})

test('a revision mismatch inside a dead claim is flagged and blocks the clean verdict', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  writeClaim(root, 's', { phase: 'validation', revision: 7 })
  const r = readOnly(root, 's')
  assert.equal(r.claim.status, 'dead')
  assert.equal(r.claim.malformed, true)
  assert.equal(r.verdict, 'interrupted')
})

test('claims of other revisions and leftover markers are listed, not removed', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  const dir = state.dirOf(root, 's')
  fs.writeFileSync(path.join(dir, '.execution-r9.json'), JSON.stringify({ action: 'run', pid: process.pid, at: new Date().toISOString(), revision: 9, phase: 'executing' }))
  fs.writeFileSync(path.join(dir, '.execution-r1.json.123.tmp'), 'torn')
  const r = readOnly(root, 's')
  assert.equal(r.verdict, 'clear')
  assert.deepEqual(r.otherClaims.map(c => [c.revision, c.status]), [[9, 'live']])
  assert.deepEqual(r.claimMarkers, ['.sdlc/s/.execution-r1.json.123.tmp'])
  const g = r.guidance.join('\n')
  assert.match(g, /another revision has a live owner/)
  assert.match(g, /lock nothing/)
})

test('unreadable or invalid state.json is diagnosed without throwing', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  const file = state.stateFile(root, 's')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  writeClaim(root, 's', { phase: 'executing' })
  fs.writeFileSync(file, JSON.stringify({ ...raw, stage: 'nowhere' }))
  const invalid = readOnly(root, 's')
  assert.equal(invalid.state.valid, false)
  assert.equal(invalid.state.revision, 1)
  assert.equal(invalid.claim.status, 'dead')
  assert.equal(invalid.claim.stateChangedSinceClaim, true)
  fs.writeFileSync(file, 'not json')
  const broken = readOnly(root, 's')
  assert.equal(broken.state.revision, null)
  assert.equal(broken.verdict, 'unknown')
  assert.match(broken.guidance.join('\n'), /current revision is unknown/)
  assert.deepEqual(broken.otherClaims.map(c => c.revision), [1])
  fs.rmSync(file)
  const missing = readOnly(root, 's')
  assert.equal(missing.state.present, false)
  assert.equal(missing.verdict, 'unknown')
})

test('invalid slugs are refused', t => {
  const root = repo(t)
  assert.throws(() => recoveryStatus(root, '../x'), /invalid slug/)
})

test('incomplete recovery evidence never certifies a clean validation stop', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  writeClaim(root, 's', { phase: 'validation', hash: undefined })
  assert.equal(readOnly(root, 's').verdict, 'interrupted')
  writeClaim(root, 's', { phase: 'validation' })
  fs.mkdirSync(path.join(root, '.git/acx/jobs/incomplete'), { recursive: true })
  assert.equal(readOnly(root, 's').jobs.ok, false)
  fs.writeFileSync(ledger.file(root), 'null\n')
  const r = readOnly(root, 's')
  assert.equal(r.calls.ok, false)
  assert.equal(r.verdict, 'interrupted')
})

test('both recovery CLI entrypoints report a live owner without touching the claim', t => {
  const root = repo(t)
  state.init(root, 's', { request: 'test' })
  writeClaim(root, 's', { phase: 'executing', pid: process.pid })
  const before = tree(root)
  for (const part of ['plugins', 'codex']) {
    const cli = path.resolve(__dirname, '../../', part, 'sdlc/runner/acx.cjs')
    const r = JSON.parse(execFileSync(process.execPath, [cli, 'state', 'recovery', 's', '--json'], { cwd: root }))
    assert.equal(r.verdict, 'active')
    assert.equal(r.readOnly, true)
    assert.deepEqual(tree(root), before)
  }
})
