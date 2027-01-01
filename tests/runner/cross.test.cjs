'use strict'
// Cross review and external calls (design D5, M3b criteria 3 and 4) on the `acx demo` repository, with fake `claude` and
// `codex` programs on PATH (no real external call is made): consent and limits, secret masking before the send, the
// call ledger with its hash chain, and the votes checked against it.
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const RUNNER = path.join(__dirname, '..', '..', 'plugins', 'sdlc', 'runner')
const ACX = path.join(RUNNER, 'acx.cjs')
const config = require(path.join(RUNNER, 'lib', 'config.cjs'))

const SECRET = 'sk-live-' + 'Zq8vW2nR5tY7uI9oP3aS6dF1gH4jK0lX'

// A fake CLI: answers like `claude -p --output-format json` or `codex exec --json -o <file>`, and logs what it was sent.
const FAKE = `'use strict'
const fs = require('node:fs')
const args = process.argv.slice(2)
const input = fs.readFileSync(0, 'utf8')
const log = process.env.FAKE_LOG
if (log) fs.appendFileSync(log, JSON.stringify({ args, input }) + '\\n')
if (process.env.PAIR_BARRIER) {
  const end = Date.now()+10000
  while (fs.readFileSync(log,'utf8').trim().split('\\n').length < 2) {
    if (Date.now()>end) process.exit(1)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20)
  }
}
const reply = JSON.parse(process.env.FAKE_REPLY || '{"verdict":"pass","summary":"ok","findings":[]}')
if (args[0] === 'exec') {
  fs.writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify(reply))
  process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'thread-fake-1' }) + '\\n' + JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 20 } }) + '\\n')
} else {
  const session = args[args.indexOf('--session-id') + 1]
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: session, uuid: 'req-fake-1', total_cost_usd: Number(process.env.FAKE_COST || 0.02), num_turns: 1, usage: { input_tokens: 100, output_tokens: 20 }, modelUsage: { 'claude-fake': {} }, structured_output: reply }))
}
`

// These tests run serially in this file. Release the private CLI directory
// after each case, including failed cases, instead of accumulating node.exe copies.
const fakeDirs = new Set()
test.afterEach(() => {
  for (const dir of fakeDirs) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    fakeDirs.delete(dir)
  }
})

function fakeBin() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-fakebin-'))
  fakeDirs.add(dir)
  fs.writeFileSync(path.join(dir, 'fake.js'), FAKE)
  if (process.platform === 'win32') fs.copyFileSync(process.execPath, path.join(dir, 'node.exe'))
  for (const name of ['claude', 'codex']) {
    // the shape npm writes: node.exe is named first, the program on the last line
    if (process.platform === 'win32') fs.writeFileSync(path.join(dir, `${name}.cmd`), `@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n"%_prog%"  "%dp0%\\fake.js" %*\r\n`)
    else { fs.writeFileSync(path.join(dir, name), `#!${process.execPath}\nrequire(${JSON.stringify(path.join(dir, 'fake.js'))})\n`); fs.chmodSync(path.join(dir, name), 0o755) }
  }
  return dir
}

function acx(dir, args, env) {
  const e = Object.assign({}, process.env)
  for (const k of Object.keys(e)) if (/^CODEX_SANDBOX/.test(k)) delete e[k] // only a test that says so runs "inside" it
  Object.assign(e, env || {})
  delete e.NODE_TEST_CONTEXT
  const r = spawnSync(process.execPath, [ACX, ...args, '--json'], { cwd: dir, encoding: 'utf8', env: e, timeout: 300000 })
  let json = null
  try { json = JSON.parse(r.stdout) } catch { /* not json */ }
  return { code: r.status, json, stderr: r.stderr }
}

const ANALYSIS = '# Analysis\n## 3. Requirements\n- REQ-001: slugify takes maxLength\n  - AC-001-1: cut at the last dash\n## 8. Preservation conditions\n- KEEP-1: existing tests are not deleted.\n'
const ok = (extra) => Object.assign({ status: 'ok', artifacts: [], signals: {}, degraded: [], error: null }, extra)

// The demo repository at the review stage of a run (gate skipped: the cross review is what is tested), with a secret in
// the change and an untracked .env.
function atReview(o = {}) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acx-cross-')), 'demo')
  const bin = fakeBin()
  const log = path.join(bin, 'calls.log')
  const env = { PATH: bin + path.delimiter + process.env.PATH, FAKE_LOG: log }
  if (o.reply) env.FAKE_REPLY = JSON.stringify(o.reply)
  if (o.cost) env.FAKE_COST = String(o.cost)
  assert.equal(acx(path.dirname(dir), ['demo', '--dir', dir]).code, 0)
  const cfg = { crossReview: { enabled: true, allowExternal: o.allowExternal !== false }, policy: Object.assign({ totalUSD: o.totalUSD || 1, perCallUSD: 0.25 }, o.tokenUSD ? { tokenUSD: o.tokenUSD } : {}) }
  fs.writeFileSync(path.join(dir, 'acx.config.json'), JSON.stringify(cfg, null, 2))
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'acx config'], { cwd: dir })
  // On Windows TEMP can use an 8.3 alias. Bind fixture consent to the same
  // Git top-level path used by the CLI, without relaxing the identity check.
  const root = require(path.join(RUNNER, 'lib', 'util.cjs')).repoRoot(dir)
  if (o.consent !== false) {
    config.grantConsent(root, { interactive: true })
    assert.equal(config.consentValid(root), true)
  }
  assert.equal(acx(dir, ['state', 'init', 'm', '--request', 'maxLength', '--host', o.host || 'codex']).code, 0)
  const d = path.join(dir, '.sdlc', 'm')
  fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS)
  acx(dir, ['state', 'approve', 'm', '--stage', 'analysis'])
  fs.writeFileSync(path.join(d, '02-design.md'), 'd')
  fs.writeFileSync(path.join(d, '02-tasks.json'), JSON.stringify({ testCmd: 'npm test', tasks: [{ id: 'TASK-1', title: 't', files: ['src/slug.js'] }] }))
  acx(dir, ['state', 'approve', 'm', '--stage', 'design'])
  fs.appendFileSync(path.join(dir, 'src', 'slug.js'), `\nconst API_KEY = "${SECRET}"\n`)
  fs.writeFileSync(path.join(dir, '.env'), `DB_PASSWORD=${SECRET}\n`)
  const rec = (step, result, extra) => { const f = path.join(d, `${step}.r.json`); fs.writeFileSync(f, JSON.stringify(result)); return acx(dir, ['state', 'record', 'm', '--step', step, '--result', f], Object.assign({}, env, extra || {})) }
  assert.equal(rec('implement', ok({ phase: 'implementation', buildOk: true, failed: [] })).code, 0)
  // the test step with the gate's real collector: the demo tests pass, the plan is empty -> gate fails, which is fine
  // here (a failed gate still leads to review)
  rec('test', ok({ phase: 'test', mode: 'full', passed: true, planFailed: false, writeFailed: false, testFiles: [] }))
  if (o.beforeReview) o.beforeReview(dir)
  return { dir, d, env, log, rec }
}

const loggedCalls = (log) => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []

test('Codex session: the review is cross-checked by claude-cli; the secret never leaves; the vote checks out against the ledger', () => {
  const { dir, d, log, rec, env } = atReview()
  const r = rec('review', ok({ phase: 'review', unresolvedHigh: 0, testsPass: true }))
  assert.equal(r.code, 0, r.stderr)
  assert.equal(r.json.cross.mode, 'cross', JSON.stringify(r.json.cross))
  const sent = loggedCalls(log)
  assert.equal(sent.length, 1)
  assert.ok(sent[0].args.includes('--tools') && sent[0].args.includes('--max-budget-usd'))
  for (const f of ['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--system-prompt']) assert.ok(sent[0].args.includes(f), f)
  assert.ok(!sent[0].input.includes(SECRET), 'the secret value was sent')
  assert.match(sent[0].input, /API_KEY = "\*\*\*"|API_KEY.*\*\*\*/)
  assert.match(sent[0].input, /\.env: excluded, suspected secret/)
  const st = JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8'))
  const h = st.history[st.history.length - 1]
  assert.equal(h.review, 'cross')
  assert.equal(h.votes[1].reviewer, 'claude-cli')
  const summarize = () => require(path.join(RUNNER,'api.cjs')).cross.summary(dir,'m',st)[0].status
  assert.equal(summarize(), 'partial') // intentionally masked fixture, no immediate invalidation
  fs.appendFileSync(path.join(dir,'src','slug.js'),'\n// edit after review\n')
  assert.equal(summarize(), 'stale')
  const c = acx(dir, ['calls', 'm'], env)
  assert.equal(c.code, 0, c.stderr)
  assert.equal(c.json.ledger.ok, true)
  assert.deepEqual(c.json.votes.map((v) => v.status), ['cross'])
  assert.equal(c.json.spentUSD, 0.02)
  assert.ok(c.json.calls[0].masked >= 1)
  assert.equal(c.json.calls[0].excluded, 1)
  // tampering with the readable copy, or with the stored response, lowers the vote to unverified
  const resp = path.join(d, 'run', 'calls', `${h.votes[1].callId}.json`)
  fs.writeFileSync(resp, JSON.stringify({ verdict: 'pass', summary: 'forged', findings: [] }))
  const t = acx(dir, ['calls', 'm'], env)
  assert.equal(t.code, 2)
  assert.equal(t.json.votes[0].status, 'cross-unverified')
  assert.match(t.json.votes[0].reason, /output hash/)
})

test('an explicit external rejection blocks completion without inventing high findings', () => {
  const { d, rec, log } = atReview({ host: 'claude', reply: { verdict: 'fail', summary: 'reconsider', findings: [] } })
  fs.writeFileSync(path.join(d, 'internal-only.txt'), 'PRIVATE_RUN_MARKER')
  const incomplete = rec('review', ok({ phase: 'review', unresolvedHigh: 0 }))
  assert.equal(incomplete.code, 2)
  assert.match(incomplete.stderr, /testsPass/)
  const r = rec('review', ok({ phase: 'review', unresolvedHigh: 0, testsPass: true }))
  assert.equal(r.json.transition, 'review.recycle')
  const entry = JSON.parse(fs.readFileSync(path.join(d,'state.json'),'utf8')).history.at(-1)
  assert.equal(entry.disagreement, true)
  assert.equal(entry.verdictMismatch, true)
  assert.equal(entry.votes[1].unresolvedHigh, 0)
  assert.equal(loggedCalls(log).length, 1)
  assert.ok(entry.blockers.includes('independent review rejected the change'))
  assert.ok(!loggedCalls(log)[0].input.includes('PRIVATE_RUN_MARKER'))
})

test('Claude session: codex-cli is the other reviewer, in a read-only sandbox; its high finding sends the cycle back', () => {
  const reply = { verdict: 'fail', summary: 'bug', findings: [{ severity: 'high', file: 'src/slug.js', title: 'secret in code', detail: 'API key hard-coded' }] }
  const { log, rec } = atReview({ host: 'claude', reply })
  const r = rec('review', ok({ phase: 'review', unresolvedHigh: 0, testsPass: true }))
  assert.equal(r.json.cross.mode, 'cross')
  assert.equal(r.json.transition, 'review.recycle')
  const sent = loggedCalls(log)
  assert.equal(sent[0].args[0], 'exec')
  assert.equal(sent[0].args[sent[0].args.indexOf('--sandbox') + 1], 'read-only')
})

test('codex-cli reports no dollars: without token prices the ledger charges the limit; with them, an estimate from the tokens', () => {
  const plain = atReview({ host: 'claude' })
  assert.equal(plain.rec('review', ok({ phase: 'review', unresolvedHigh: 0, testsPass: true })).json.cross.mode, 'cross')
  const c0 = acx(plain.dir, ['calls', 'm']).json
  assert.equal(c0.calls[0].usd, null)
  assert.equal(c0.leftUSD, 0.75)
  // the fake reports 100 input and 20 output tokens: 100 * 2 + 20 * 10 = 400 micro-dollars
  const priced = atReview({ host: 'claude', tokenUSD: { 'codex-cli': { inputPerMTok: 2, outputPerMTok: 10 } } })
  assert.equal(priced.rec('review', ok({ phase: 'review', unresolvedHigh: 0, testsPass: true })).json.cross.mode, 'cross')
  const c1 = acx(priced.dir, ['calls', 'm'])
  assert.deepEqual([c1.json.calls[0].usd, c1.json.calls[0].usdSource, c1.json.estimatedCalls, c1.json.leftUSD], [0.0004, 'estimated', 1, 0.9996])
  assert.equal(c1.json.ledger.ok, true)
  assert.equal(c1.json.votes[0].status, 'cross')
  const bad = acx(priced.dir, ['config', 'check'])
  assert.equal(bad.code, 0, bad.stderr)
  fs.writeFileSync(path.join(priced.dir, 'acx.config.json'), JSON.stringify({ policy: { totalUSD: 1, perCallUSD: 0.25, tokenUSD: { 'codex-cli': { inputPerMTok: 2 } } } }))
  const chk = acx(priced.dir, ['config', 'check'])
  assert.match(JSON.stringify(chk.json) + chk.stderr, /tokenUSD\.codex-cli needs inputPerMTok and outputPerMTok/)
})

test('no export consent, or allowExternal off: no external call, single review with the reason (criterion 3)', () => {
  for (const o of [{ consent: false }, { allowExternal: false }]) {
    const { log, rec, dir } = atReview(o)
    const r = rec('review', ok({ phase: 'review', unresolvedHigh: 0, testsPass: true }))
    assert.equal(r.code, 0, r.stderr)
    assert.equal(r.json.cross, null)
    assert.equal(loggedCalls(log).length, 0)
    const st = JSON.parse(fs.readFileSync(path.join(dir, '.sdlc', 'm', 'state.json'), 'utf8'))
    const last = st.history[st.history.length - 1]
    assert.equal(last.review, 'single')
    assert.match(last.reviewNote, o.consent === false ? /consent/ : /allowExternal/)
  }
})

test('implement turns allowExternal on in acx.config.json during the run: still no external call (criterion 3)', () => {
  const { log, rec } = atReview({ allowExternal: false, beforeReview: (dir) => {
    fs.writeFileSync(path.join(dir, 'acx.config.json'), JSON.stringify({ crossReview: { enabled: true, allowExternal: true }, policy: { totalUSD: 100, perCallUSD: 50 } }))
  } })
  rec('review', ok({ phase: 'review', unresolvedHigh: 0, testsPass: true }))
  assert.equal(loggedCalls(log).length, 0)
})

test('the dollar limit of the run stops external calls: the next review is single, and says why', () => {
  // totalUSD 0.3, perCallUSD 0.25: the first call is charged 0.1 -> 0.2 left, below one call's limit
  const { rec, log, dir, env } = atReview({ totalUSD: 0.3, cost: 0.1 })
  assert.equal(rec('review', ok({ phase: 'review', unresolvedHigh: 1, testsPass: true })).json.cross.mode, 'cross')
  rec('test', ok({ phase: 'test', mode: 'full', passed: true, planFailed: false, writeFailed: false, testFiles: [] }))
  const r2 = rec('review', ok({ phase: 'review', unresolvedHigh: 0, testsPass: true }))
  assert.equal(r2.json.cross.mode, 'single')
  assert.match(r2.json.cross.reason, /dollar limit reached for this run/)
  assert.equal(loggedCalls(log).length, 1)
  const calls = acx(dir, ['calls', 'm'], env).json
  assert.equal(calls.leftUSD, 0.2)
  const st = JSON.parse(fs.readFileSync(path.join(dir, '.sdlc', 'm', 'state.json'), 'utf8'))
  assert.equal(st.history[st.history.length - 1].review, 'single')
})

test('the ledger lives outside the working tree and a broken chain is reported', () => {
  const { dir, rec, env } = atReview()
  rec('review', ok({ phase: 'review', unresolvedHigh: 0, testsPass: true }))
  const ledgerFile = path.resolve(dir, spawnSync('git', ['rev-parse', '--git-path', 'acx/calls.jsonl'], { cwd: dir, encoding: 'utf8' }).stdout.trim())
  assert.ok(ledgerFile.includes(`${path.sep}.git${path.sep}`))
  const lines = fs.readFileSync(ledgerFile, 'utf8').trim().split('\n')
  const row = JSON.parse(lines[1]); row.usd = 0.0001
  lines[1] = JSON.stringify(row)
  fs.writeFileSync(ledgerFile, lines.join('\n') + '\n')
  const c = acx(dir, ['calls', 'm'], env)
  assert.equal(c.code, 2)
  assert.equal(c.json.ledger.ok, false)
  assert.equal(c.json.votes[0].status, 'cross-unverified')
})

test('inside the Codex sandbox an allowed cross review stops with nothing recorded; approved outside it (variable still set), it runs (decision (a))', () => {
  const { dir, d, env, log, rec } = atReview()
  const before = JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8')).history.length
  const f = path.join(d, 'review.r.json')
  fs.writeFileSync(f, JSON.stringify(ok({ phase: 'review', unresolvedHigh: 0, testsPass: true })))
  const sandbox = Object.assign({}, env, { CODEX_SANDBOX: 'seatbelt' })
  // the sandbox keeps .git read-only: stand in for that by making the write probe impossible (a folder in its place)
  const probe = path.resolve(dir, spawnSync('git', ['rev-parse', '--git-path', 'acx/.write-probe'], { cwd: dir, encoding: 'utf8' }).stdout.trim())
  fs.mkdirSync(probe, { recursive: true })
  const r = acx(dir, ['state', 'record', 'm', '--step', 'review', '--result', f], sandbox)
  assert.equal(r.code, 2)
  assert.match(r.stderr, /calls claude-cli .*outside the sandbox/s)
  assert.equal(loggedCalls(log).length, 0)
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8')).history.length, before)
  // approved to run outside the sandbox: the CODEX_SANDBOX variable is still there (seen on Windows), but .git is writable
  fs.rmSync(probe, { recursive: true })
  const out = acx(dir, ['state', 'record', 'm', '--step', 'review', '--result', f], sandbox)
  assert.equal(out.code, 0, out.stderr)
  assert.equal(out.json.cross.mode, 'cross')
  assert.equal(loggedCalls(log).length, 1)
})

test('a PATH without the claude program: the folder acx doctor --record stored is used', () => {
  const { dir, env, log, rec } = atReview()
  const bin = env.PATH.split(path.delimiter)[0]
  // a PATH with git only (never a real claude or codex: the test checks that before calling)
  const gitDir = process.env.PATH.split(path.delimiter).find((p) => fs.existsSync(path.join(p, process.platform === 'win32' ? 'git.exe' : 'git')))
  const narrow = gitDir // node itself is started by its full path; its folder may hold a real claude
  const adapters = require(path.join(RUNNER, 'lib', 'adapters.cjs'))
  assert.equal(adapters.resolve('claude', { PATH: narrow }), null, 'claude must not be reachable on the narrow PATH')
  assert.equal(adapters.resolve('codex', { PATH: narrow }), null, 'codex must not be reachable on the narrow PATH')
  const py = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import sys;print(sys.executable)'], { encoding: 'utf8' }).stdout.trim()
  const envFile = path.resolve(dir, spawnSync('git', ['rev-parse', '--git-path', 'acx/env.json'], { cwd: dir, encoding: 'utf8' }).stdout.trim())
  fs.mkdirSync(path.dirname(envFile), { recursive: true })
  fs.writeFileSync(envFile, JSON.stringify({ python: py, programs: { claude: bin, codex: bin } }))
  const r = rec('review', ok({ phase: 'review', unresolvedHigh: 0, testsPass: true }), { PATH: narrow })
  assert.equal(r.json.cross.mode, 'cross', JSON.stringify(r.json.cross))
  assert.equal(loggedCalls(log).length, 1)
})
test('supervised CLI binds plan and prevents duplicate sends',()=>{
 const {dir,env,log}=atReview({reply:{answer:'ok'}})
 const file=path.join(dir,'.sdlc','m','plan.json')
 fs.writeFileSync(file,JSON.stringify({limit:1,tasks:[{id:'one',host:'claude',role:'review',prompt:'test',dependsOn:[]},{id:'two',host:'codex',role:'review',prompt:'recheck',dependsOn:['one']}]}))
 const home=path.dirname(dir)
 const script=path.resolve(__dirname,'../../apps/studio/src/agents.mjs')
 const run=(...args)=>spawnSync(process.execPath,[script,file,'--supervised','m',...args],{cwd:dir,encoding:'utf8',timeout:60000,env:{...process.env,...env,HOME:home,USERPROFILE:home}})
 const preview=run()
 assert.equal(preview.status,0,preview.stderr)
 const {id}=JSON.parse(preview.stdout)
 assert.notEqual(run('wrong').status,0)
 assert.equal(JSON.parse(preview.stdout).transferApproval,'legacy-plan')
 const each=JSON.parse(run('--review-each').stdout)
 assert.equal(each.transferApproval,'each')
 assert.notEqual(each.id,id)
 assert.notEqual(run(each.id).status,0)
 assert.notEqual(run(id,'--review-eac').status,0)
 const strict=run(each.id,'--review-each')
 assert.notEqual(strict.status,0)
 assert.match(strict.stderr,/Direct confirmation required/)
 assert.equal(fs.existsSync(log),false)
 const sent=run(id)
 assert.equal(sent.status,0,sent.stderr)
 assert.equal(JSON.parse(sent.stdout).answers[0].output,'ok')
 assert.notEqual(run(id).status,0)
 assert.equal(loggedCalls(log).length,2)
})
test('paired analysis overlaps hosts with a verified ledger and a conditional followup',async()=>{
 const {proposal}=await import('../../apps/studio/src/agentPolicy.ts')
 const ledger=require(path.join(RUNNER,'lib','ledger.cjs'))
 for(const totalUSD of [1,0.25]){
  const {dir,env,log}=atReview({totalUSD,reply:{answer:'REVISE\nfix'}})
  const file=path.join(dir,'.sdlc','m','plan.json')
  fs.writeFileSync(file,JSON.stringify(proposal('check','lead',true,true,true,4,true,true)))
  const home=path.dirname(dir)
  const script=path.resolve(__dirname,'../../apps/studio/src/agents.mjs')
  const run=(...args)=>spawnSync(process.execPath,[script,file,'--supervised','m',...args],{cwd:dir,encoding:'utf8',timeout:60000,env:{...process.env,...env,PAIR_BARRIER:'1',HOME:home,USERPROFILE:home}})
  const preview=run()
  assert.equal(preview.status,0,preview.stderr)
  const {id,effectiveConcurrency}=JSON.parse(preview.stdout)
  assert.equal(effectiveConcurrency,2)
  const sent=run(id)
  if(totalUSD===1){
   assert.equal(sent.status,0,sent.stderr)
   assert.equal(loggedCalls(log).length,4)
   assert.deepEqual(ledger.rows(dir).map(r=>r.phase),['reserve','reserve','done','done','reserve','done','reserve','done'])
  }else{
   assert.notEqual(sent.status,0)
   assert.equal(fs.existsSync(log),false)
   assert.equal(ledger.rows(dir).length,0)
  }
  assert.deepEqual(ledger.verify(dir,'m').problems,[])
 }
})
