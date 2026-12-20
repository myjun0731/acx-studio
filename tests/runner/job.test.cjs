'use strict'
// External implementer jobs (`acx job`, M3b): with roles.implementer claude-cli and export allowed, `acx run` turns the
// implement step into jobs. A fake `claude` (no real call) proposes file contents per task.
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const RUNNER = path.join(__dirname, '..', '..', 'plugins', 'sdlc', 'runner')
const ACX = path.join(RUNNER, 'acx.cjs')

// Answers by the task id found in the prompt: FAKE_REPLIES = {"TASK-1": {...}, ...}
const FAKE = `'use strict'
const fs = require('node:fs')
const args = process.argv.slice(2)
const input = fs.readFileSync(0, 'utf8')
const replies = JSON.parse(process.env.FAKE_REPLIES)
const id = Object.keys(replies).find((k) => input.includes('"id": "' + k + '"'))
const session = args[args.indexOf('--session-id') + 1]
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: session, uuid: 'req-' + id, total_cost_usd: 0.01, usage: {}, modelUsage: {}, structured_output: replies[id] }))
`

function fakeBin() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-fakebin-'))
  fs.writeFileSync(path.join(dir, 'fake.js'), FAKE)
  if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'claude.cmd'), '@ECHO off\r\n"%dp0%\\fake.js" %*\r\n')
  else { fs.writeFileSync(path.join(dir, 'claude'), `#!/usr/bin/env node\nrequire(${JSON.stringify(path.join(dir, 'fake.js'))})\n`); fs.chmodSync(path.join(dir, 'claude'), 0o755) }
  return dir
}

function acx(dir, args, env) {
  const e = Object.assign({}, process.env, env || {})
  // Windows inherits Path as well as PATH. Only dispatch to the fixture.
  if (env && env.PATH) {
    if (process.platform === 'win32') for (const key of Object.keys(e)) if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete e[key]
    const hit = require(path.join(RUNNER, 'lib', 'adapters.cjs')).resolve('claude', e)
    assert.equal(hit?.dir, env.PATH.split(path.delimiter)[0])
  }
  delete e.NODE_TEST_CONTEXT
  const r = spawnSync(process.execPath, [ACX, ...args, '--json'], { cwd: dir, encoding: 'utf8', env: e, timeout: 300000 })
  let json = null
  try { json = JSON.parse(r.stdout) } catch { /* not json */ }
  return { code: r.status, json, stderr: r.stderr }
}

const git = (dir, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' })
const ANALYSIS = '# Analysis\n## 3. Requirements\n- REQ-001: maxLength\n  - AC-001-1: cut\n## 8. Preservation conditions\n- KEEP-1: Existing test cases are not deleted.\n'

test('an external implementer: jobs applied per task, secret files and foreign paths refused, rollback restores', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acx-job-')), 'demo')
  assert.equal(acx(path.dirname(dir), ['demo', '--dir', dir]).code, 0)
  fs.writeFileSync(path.join(dir, 'src', 'settings.js'), 'module.exports = { token: "ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8" }\n')
  fs.writeFileSync(path.join(dir, 'acx.config.json'), JSON.stringify({ roles: { implementer: 'claude-cli' }, crossReview: { enabled: false, allowExternal: true }, policy: { totalUSD: 1, perCallUSD: 0.1 } }))
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'setup')
  require(path.join(RUNNER, 'lib', 'config.cjs')).grantConsent(require(path.join(RUNNER, 'lib', 'util.cjs')).repoRoot(dir), { interactive: true })
  assert.equal(acx(dir, ['state', 'init', 'j', '--request', 'r', '--host', 'codex']).code, 0)
  const d = path.join(dir, '.sdlc', 'j')
  fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS)
  acx(dir, ['state', 'approve', 'j', '--stage', 'analysis'])
  fs.writeFileSync(path.join(d, '02-design.md'), '# Design\n')
  fs.writeFileSync(path.join(d, '02-tasks.json'), JSON.stringify({ testCmd: 'npm test', tasks: [
    { id: 'TASK-1', title: 'slug', files: ['src/slug.js'], kind: 'edit', executor: 'workflow' },
    { id: 'TASK-2', title: 'settings', files: ['src/settings.js'], dependsOn: ['TASK-1'], kind: 'edit', executor: 'workflow' },
    { id: 'TASK-3', title: 'readme', files: ['README.md'], kind: 'edit', executor: 'workflow' },
    { id: 'TASK-4', title: 'migrate prod', files: [], kind: 'manual', executor: 'session' },
  ] }))
  acx(dir, ['state', 'approve', 'j', '--stage', 'design'])
  const original = fs.readFileSync(path.join(dir, 'src', 'slug.js'), 'utf8')
  const NEW_SLUG = original + '// reviewed\n'
  const bin = fakeBin()
  const env = { PATH: bin + path.delimiter + process.env.PATH, FAKE_REPLIES: JSON.stringify({
    'TASK-1': { summary: 'simplified', files: [{ path: 'src/slug.js', content: NEW_SLUG }] },
    'TASK-2': { summary: 'x', files: [{ path: 'src/settings.js', content: 'module.exports = { token: "***" }\n' }] },
    'TASK-3': { summary: 'x', files: [{ path: 'package.json', content: '{}' }] },
  }) }
  const n = acx(dir, ['next', 'j'], env).json
  assert.deepEqual([n.role, n.adapter], ['implementer', 'claude-cli'])
  const r = acx(dir, ['run', 'j'], env)
  assert.equal(r.code, 0, r.stderr)
  assert.equal(r.json.jobs.length, 1)
  assert.deepEqual(r.json.failed.sort(), ['TASK-2', 'TASK-3'])
  assert.match(r.json.notes.join('\n'), /src\/settings\.js holds secret values/)
  assert.match(r.json.notes.join('\n'), /outside the task: package\.json/)
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'slug.js'), 'utf8'), NEW_SLUG)
  assert.match(fs.readFileSync(path.join(dir, 'src', 'settings.js'), 'utf8'), /ghp_A1b2/)
  assert.equal(r.json.transition, 'implement.retry')
  const st = JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8'))
  assert.equal(st.history[st.history.length - 1].adapter, 'claude-cli')
  assert.equal(acx(dir, ['calls', 'j'], env).json.calls.length, 3)
  // rollback: restored; a file changed after the job is kept and reported
  const list = acx(dir, ['job', 'list', 'j']).json.jobs
  assert.equal(list[0].task, 'TASK-1')
  const rb = acx(dir, ['job', 'rollback', 'j', '--all'])
  assert.equal(rb.code, 0, rb.stderr)
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'slug.js'), 'utf8'), original)
  assert.equal(acx(dir, ['job', 'rollback', 'j', '--all']).json.restored.length, 0)
})

test('a proposal that breaks the approved checkpoint command stops the later waves', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acx-job-')), 'demo')
  acx(path.dirname(dir), ['demo', '--dir', dir])
  fs.writeFileSync(path.join(dir, 'acx.config.json'), JSON.stringify({ roles: { implementer: 'claude-cli' }, crossReview: { enabled: false, allowExternal: true }, policy: { totalUSD: 1, perCallUSD: 0.1 } }))
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'setup')
  require(path.join(RUNNER, 'lib', 'config.cjs')).grantConsent(require(path.join(RUNNER, 'lib', 'util.cjs')).repoRoot(dir), { interactive: true })
  acx(dir, ['state', 'init', 'j', '--request', 'r', '--host', 'codex'])
  const d = path.join(dir, '.sdlc', 'j')
  fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS)
  acx(dir, ['state', 'approve', 'j', '--stage', 'analysis'])
  fs.writeFileSync(path.join(d, '02-design.md'), '# Design\n')
  fs.writeFileSync(path.join(d, '02-tasks.json'), JSON.stringify({ testCmd: 'npm test', tasks: [
    { id: 'TASK-1', title: 'slug', files: ['src/slug.js'] }, { id: 'TASK-2', title: 'readme', files: ['README.md'], dependsOn: ['TASK-1'] }] }))
  acx(dir, ['state', 'approve', 'j', '--stage', 'design'])
  const bin = fakeBin()
  const env = { PATH: bin + path.delimiter + process.env.PATH, FAKE_REPLIES: JSON.stringify({
    'TASK-1': { summary: 'broken', files: [{ path: 'src/slug.js', content: "module.exports = { slugify: () => '' }\n" }] },
    'TASK-2': { summary: 'x', files: [{ path: 'README.md', content: 'x' }] } }) }
  const r = acx(dir, ['run', 'j'], env)
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.json.notes.join('\n'), /checkpoint failed after wave/)
  assert.deepEqual(r.json.recovered, ['TASK-1'])
  assert.deepEqual(r.json.skipped, ['TASK-2'])
  assert.deepEqual(r.json.next.args.only, ['TASK-1', 'TASK-2'])
  const entry = JSON.parse(fs.readFileSync(path.join(d, 'state.json'))).history.at(-1)
  assert.deepEqual(entry.failed, ['TASK-1', 'TASK-2'])
  assert.deepEqual(entry.skipped, ['TASK-2'])
  assert.equal(entry.jobs.length, 1)
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'src/slug.js'), 'utf8'), /slugify: \(\) => ''/)
  assert.equal(acx(dir, ['calls', 'j'], env).json.calls.length, 1, 'TASK-2 was not sent')
})

test('a concurrent create rolls back only published files of the interrupted task', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acx-job-')), 'demo')
  acx(path.dirname(dir), ['demo', '--dir', dir])
  fs.writeFileSync(path.join(dir, 'acx.config.json'), JSON.stringify({ roles: { implementer: 'claude-cli' }, crossReview: { enabled: false, allowExternal: true }, policy: { totalUSD: 1, perCallUSD: 0.1 } }))
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'setup')
  require(path.join(RUNNER, 'lib', 'config.cjs')).grantConsent(require(path.join(RUNNER, 'lib', 'util.cjs')).repoRoot(dir), { interactive: true })
  acx(dir, ['state', 'init', 'j', '--request', 'r', '--host', 'codex'])
  const d = path.join(dir, '.sdlc', 'j')
  fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS)
  acx(dir, ['state', 'approve', 'j', '--stage', 'analysis'])
  fs.writeFileSync(path.join(d, '02-design.md'), '# Design\n')
  fs.writeFileSync(path.join(d, '02-tasks.json'), JSON.stringify({ tasks: [
    { id: 'TASK-1', title: 'first', files: ['first.txt'] },
    { id: 'TASK-2', title: 'second', files: ['second.txt', 'race.txt'] }] }))
  acx(dir, ['state', 'approve', 'j', '--stage', 'design'])
  const bin = fakeBin()
  const preload = path.join(bin, 'race.cjs')
  fs.writeFileSync(preload, `const fs = require('node:fs')
const link = fs.linkSync
fs.linkSync = (src, dst) => {
  if (dst.endsWith('race.txt')) fs.writeFileSync(dst, 'user', { flag: 'wx' })
  return link(src, dst)
}`)
  const r = acx(dir, ['run', 'j'], {
    PATH: bin + path.delimiter + process.env.PATH, NODE_OPTIONS: '--require="' + preload.replaceAll('\\', '/') + '"',
    FAKE_REPLIES: JSON.stringify({
      'TASK-1': { summary: 'first', files: [{ path: 'first.txt', content: 'keep' }] },
      'TASK-2': { summary: 'second', files: [{ path: 'second.txt', content: 'undo' }, { path: 'race.txt', content: 'proposal' }] }
    })
  })
  assert.equal(r.code, 0, r.stderr)
  assert.deepEqual(r.json.recovered, ['TASK-2'])
  assert.deepEqual(r.json.next.args.only, ['TASK-2'])
  assert.equal(fs.readFileSync(path.join(dir, 'first.txt'), 'utf8'), 'keep')
  assert.equal(fs.existsSync(path.join(dir, 'second.txt')), false)
  assert.equal(fs.readFileSync(path.join(dir, 'race.txt'), 'utf8'), 'user')
})
