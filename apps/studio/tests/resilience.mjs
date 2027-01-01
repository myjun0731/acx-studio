// Resilience / soak stress for the runner state CLI (1.1.0).
// Drives the real `acx state` CLI in throwaway git repositories:
//   1. concurrent approval writers racing one review token (distinct and duplicated operation IDs)
//   2. interrupted state: a stale writer lock left by a dead process, and a writer killed mid-approval
//   3. restart/replay: a fresh process replays the operation ID and stale tokens stay refused
// Usage: node apps/studio/tests/resilience.mjs [--cycles N] [--writers N] [--kill-max-ms N] [--timeout-ms N] [--keep]
// Env fallbacks: ACX_SOAK_CYCLES, ACX_SOAK_WRITERS, ACX_SOAK_KILL_MAX_MS, ACX_SOAK_TIMEOUT_MS, ACX_SOAK_KEEP=1
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn, spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ACX = path.resolve(HERE, '..', '..', '..', 'plugins', 'sdlc', 'runner', 'acx.cjs')
const ANALYSIS = '# Analysis\n## 3. Requirements\n- REQ-001: a feature\n  - AC-001-1: it works\n## 8. Preservation conditions\n- KEEP-1: existing tests are not deleted.\n'
const TASKS = {testCmd: 'npm test', tasks: [{id: 'TASK-1', title: 't', files: ['a.js'], kind: 'edit', executor: 'workflow'}]}
const SLUG = 'soak'

function options(argv) {
  const flag = name => { const i = argv.indexOf('--' + name); return i < 0 ? undefined : argv[i + 1] }
  const int = (name, env, def, min) => {
    const raw = flag(name) ?? process.env[env]
    if (raw === undefined) return def
    const n = Number(raw)
    if (!Number.isInteger(n) || n < min) throw new Error(`--${name} must be an integer >= ${min}`)
    return n
  }
  return {
    cycles: int('cycles', 'ACX_SOAK_CYCLES', 3, 1),
    writers: int('writers', 'ACX_SOAK_WRITERS', 6, 2),
    killMaxMs: int('kill-max-ms', 'ACX_SOAK_KILL_MAX_MS', 400, 0),
    timeoutMs: int('timeout-ms', 'ACX_SOAK_TIMEOUT_MS', 60000, 1000),
    keep: argv.includes('--keep') || process.env.ACX_SOAK_KEEP === '1',
  }
}

// Host markers would change recorded host metadata; keep runs neutral.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CODEX_|CLAUDECODE$|CLAUDE_CODE_)/.test(k)))

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-resilience-'))
  const g = (...a) => { const r = spawnSync('git', a, {cwd: dir, encoding: 'utf8'}); assert.equal(r.status, 0, r.stderr) }
  g('init', '-q')
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
  return dir
}

function parse(stdout) { try { return JSON.parse(stdout) } catch { return null } }

function acxSync(dir, args) {
  const r = spawnSync(process.execPath, [ACX, ...args, '--json'], {cwd: dir, encoding: 'utf8', env: ENV})
  return {code: r.status, json: parse(r.stdout), stderr: r.stderr}
}

// An independent OS process; `killAfter` (ms) interrupts it with SIGKILL to simulate a crash.
function acxAsync(dir, args, {killAfter, timeoutMs}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [ACX, ...args, '--json'], {cwd: dir, env: ENV, windowsHide: true})
    let stdout = '', stderr = '', killed = false
    child.stdout.on('data', d => { stdout += d })
    child.stderr.on('data', d => { stderr += d })
    const kill = () => { killed = true; child.kill('SIGKILL') }
    const k = killAfter === undefined ? null : setTimeout(kill, killAfter)
    const t = setTimeout(kill, timeoutMs)
    child.on('close', code => {
      clearTimeout(t); if (k) clearTimeout(k)
      resolve({pid: child.pid, code, killed, json: parse(stdout), stderr})
    })
  })
}

const stateDir = dir => path.join(dir, '.sdlc', SLUG)
const lockFile = dir => path.join(dir, '.sdlc', '.' + SLUG + '.writer')
const readState = dir => {
  const raw = fs.readFileSync(path.join(stateDir(dir), 'state.json'), 'utf8')
  return JSON.parse(raw) // throws on a torn write: atomicity is part of the contract
}
const approvals = (dir, stage) => readState(dir).approvals.filter(a => a.stage === stage)
const preview = (dir, stage) => {
  const r = acxSync(dir, ['state', 'preview', SLUG, '--stage', stage])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.json.reviewToken, /^[a-f0-9]{64}$/)
  return r.json.reviewToken
}
const approveArgs = (stage, token, id) => ['state', 'approve', SLUG, '--stage', stage, '--review-token', token, '--operation-id', id]

function alive(pid) {
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

// Manual recovery as an operator would do it: only a lock whose owner is gone may be removed.
function recoverLock(dir) {
  const file = lockFile(dir)
  if (!fs.existsSync(file)) return false
  const pid = Number(fs.readFileSync(file, 'utf8'))
  assert.ok(Number.isInteger(pid) && pid > 0, 'writer lock holds a PID')
  assert.equal(alive(pid), false, `writer lock owner ${pid} is still alive`)
  fs.unlinkSync(file)
  return true
}

function deadPid() {
  const r = spawnSync(process.execPath, ['-e', 'process.exit(0)'])
  assert.equal(r.status, 0)
  return r.pid
}

// A late contender may reach preview after the winner has advanced the stage.
const reviewConflict = /review (?:stage )?conflict/
const BENIGN = /state writer busy|outcome unknown|operation conflict/

async function cycle(n, o, stats) {
  const dir = repo()
  try {
    assert.equal(acxSync(dir, ['state', 'init', SLUG, '--request', 'resilience soak']).code, 0)
    fs.writeFileSync(path.join(stateDir(dir), '01-analysis.md'), ANALYSIS)

    // 1. Concurrent writers: one token, distinct IDs plus a pair sharing one ID.
    const tokenA = preview(dir, 'analysis')
    const ids = Array.from({length: o.writers}, (_, i) => `race-${n}-${i}`)
    ids.push(`race-${n}-0`)
    const race = await Promise.all(ids.map(id => acxAsync(dir, approveArgs('analysis', tokenA, id), {timeoutMs: o.timeoutMs})))
    for (const r of race) {
      assert.equal(r.killed, false, 'writer timed out')
      assert.ok(r.code === 0 || (r.code === 2 && (BENIGN.test(r.stderr) || reviewConflict.test(r.stderr))), `unexpected writer outcome ${r.code}: ${r.stderr}`)
    }
    const fresh = race.filter(r => r.code === 0 && !r.json.replayed)
    assert.equal(fresh.length, 1, `exactly one writer commits (got ${fresh.length})`)
    stats.busy += race.filter(r => /busy/.test(r.stderr)).length
    stats.conflicts += race.filter(r => reviewConflict.test(r.stderr)).length
    stats.replays += race.filter(r => r.code === 0 && r.json.replayed).length
    assert.equal(fs.existsSync(lockFile(dir)), false, 'no writer lock left after the race')
    assert.equal(approvals(dir, 'analysis').length, 1)
    assert.equal(readState(dir).stage, 'design')
    const winner = ids[race.indexOf(fresh[0])]

    // 2a. Stale lock from a dead process blocks writes without touching state.
    fs.writeFileSync(path.join(stateDir(dir), '02-design.md'), '# design\n')
    fs.writeFileSync(path.join(stateDir(dir), '02-tasks.json'), JSON.stringify(TASKS))
    const tokenD = preview(dir, 'design')
    const before = fs.readFileSync(path.join(stateDir(dir), 'state.json'), 'utf8')
    fs.writeFileSync(lockFile(dir), String(deadPid()))
    const blocked = acxSync(dir, approveArgs('design', tokenD, `stale-${n}`))
    assert.equal(blocked.code, 2)
    assert.match(blocked.stderr, /state writer busy/)
    assert.equal(fs.readFileSync(path.join(stateDir(dir), 'state.json'), 'utf8'), before, 'blocked writer left state untouched')
    assert.equal(recoverLock(dir), true)
    stats.staleLocks++

    // 2b. A writer killed at a random point, then a restarted process retries the same operation.
    const killId = `kill-${n}`
    const killed = await acxAsync(dir, approveArgs('design', tokenD, killId), {killAfter: Math.floor(Math.random() * (o.killMaxMs + 1)), timeoutMs: o.timeoutMs})
    if (killed.killed) stats.kills++
    if (recoverLock(dir)) stats.recoveredLocks++
    readState(dir)
    const retry = acxSync(dir, approveArgs('design', tokenD, killId))
    let committedId = killId
    if (retry.code === 0) {
      if (retry.json.replayed) stats.replays++
    } else {
      assert.equal(retry.code, 2, retry.stderr)
      assert.match(retry.stderr, /outcome unknown|review conflict/)
      stats.reconciled++
      // Reconcile from state, never by guessing: approve again only when the approval did not land.
      if (approvals(dir, 'design').length === 0) {
        committedId = `kill-${n}-retry`
        const again = acxSync(dir, approveArgs('design', preview(dir, 'design'), committedId))
        assert.equal(again.code, 0, again.stderr)
      } else committedId = null
    }
    const st = readState(dir)
    assert.equal(approvals(dir, 'design').length, 1, 'exactly one design approval after interruption')
    assert.equal(st.stage, 'implement')
    assert.equal(fs.existsSync(lockFile(dir)), false)

    // 3. Restart/replay from new processes: idempotent IDs, stale tokens refused.
    const replay = acxSync(dir, approveArgs('analysis', tokenA, winner))
    assert.equal(replay.code, 0, replay.stderr)
    assert.equal(replay.json.replayed, true)
    if (committedId) {
      const again = acxSync(dir, approveArgs('design', tokenD, committedId))
      if (committedId === killId) { assert.equal(again.code, 0, again.stderr); assert.equal(again.json.replayed, true) }
    }
    assert.equal(acxSync(dir, approveArgs('analysis', tokenA, `late-${n}`)).code, 2, 'stale token refused after restart')
    assert.equal(acxSync(dir, ['state', 'verify', SLUG]).code, 0)
    assert.equal(readState(dir).approvals.length, 2, 'replays never add approvals')
    stats.cycles++
  } finally {
    if (o.keep) console.log(`fixture kept: ${dir}`)
    else fs.rmSync(dir, {recursive: true, force: true})
  }
}

async function main() {
  const o = options(process.argv.slice(2))
  const stats = {cycles: 0, busy: 0, conflicts: 0, replays: 0, staleLocks: 0, kills: 0, recoveredLocks: 0, reconciled: 0}
  const started = Date.now()
  for (let n = 1; n <= o.cycles; n++) {
    await cycle(n, o, stats)
    console.log(`cycle ${n}/${o.cycles} ok`)
  }
  console.log(JSON.stringify({ok: true, options: o, stats, ms: Date.now() - started}))
}

main().catch(error => {
  console.error(error?.stack || String(error))
  process.exitCode = 1
})
