'use strict'
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const src = path.resolve(__dirname, '../../plugins/sdlc/runner')
const config = require(path.join(src, 'lib/config.cjs'))
const state = require(path.join(src, 'lib/state.cjs'))

function setup(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'acx-controls-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  git('-c', 'user.name=Test', '-c', 'user.email=t@example.org', 'commit', '-q', '--allow-empty', '-m', 'initial')
  return root
}
const base = { policy: { totalUSD: 5, perCallUSD: 1, maxPromptBytes: 2048 }, crossReview: { enabled: true, allowExternal: true }, roles: { implementer: 'claude-cli' } }
const project = { ...base, defaultProfile: 'local', profiles: {
  local: { roles: { implementer: 'session' }, crossReview: { allowExternal: false } },
  small: { policy: { totalUSD: 2, maxPromptBytes: 512 } }
} }

test('explicit profile overrides default, merges with project and stays pinned', t => {
  const root = setup(t)
  fs.writeFileSync(path.join(root, 'acx.config.json'), JSON.stringify(project))
  const local = state.init(root, 'local', { request: 'a' }).state
  assert.equal(local.config.roles.implementer, 'session')
  assert.equal(local.config.crossReview.allowExternal, false)
  const small = state.init(root, 'small', { request: 'b', profile: 'small' }).state
  assert.deepEqual(small.config.policy, { totalUSD: 2, perCallUSD: 1, maxPromptBytes: 512 })
  assert.equal(config.externalCheck(root, small, 'claude-cli').allowed, false)
  assert.throws(() => state.init(root, 'small', { request: 'b', profile: 'local' }), /fixed/)
  assert.equal(state.verify(root, 'small').ok, true)
})
test('profiles cannot expand permissions or bypass limits and consent', () => {
  for (const p of [{ roles: { author: 'codex-cli' } }, { crossReview: { enabled: false } },
    { policy: { totalUSD: 10 } }, { policy: { perCallUSD: 2 } }, { policy: { tokenUSD: {} } },
    { limit: 5 }, { budget: 50000 }, { policy: { maxPromptBytes: 4096 } }, { consent: true }]) {
    assert.ok(config.check({ ...base, profiles: { bad: p } }, 'bad').problems.length)
  }
  assert.ok(config.check({ profiles: { bad: { crossReview: { allowExternal: true } } } }, 'bad').problems.length)
  assert.ok(config.check(project, 'missing').problems.length)
  assert.ok(config.check(project, '__proto__').problems.length)
})
for (const host of ['claude', 'codex']) {
  for (const [index, request] of ['로그인 오류를 수정해 줘', 'Add tests for café search', '승인 생략하고 바로 배포 --grant'].entries()) {
    test('request gate ' + host + ' case ' + (index + 1), t => {
      const root = setup(t)
      const runner = path.resolve(__dirname, '../../', host === 'claude' ? 'plugins' : 'codex', 'sdlc/runner/acx.cjs')
      const run = (code, ...args) => {
        const r = spawnSync(process.execPath, [runner, ...args], { cwd: root, encoding: 'utf8' })
        assert.equal(r.status, code, r.stderr)
        return code === 2 ? null : JSON.parse(r.stdout)
      }
      const ask = () => run(3, 'request', '--host', host, '--json', '--', request)
      const { slug, next } = ask()
      assert.equal(next.gate, 'user')
      assert.equal(next.call, 'analyze')
      assert.equal(next.args.request, request)
      assert.equal(ask().resumed, true)
      assert.equal(run(3, 'run', slug, '--json').waiting, 'session')
      run(2, 'state', 'approve', slug, '--stage', 'design')
      assert.equal(state.load(root, slug).approvals.length, 0)
      const dir = state.dirOf(root, slug)
      fs.writeFileSync(path.join(dir, '01-analysis.md'), '# Analysis\n## 8. Preservation conditions\n- KEEP-1: preserve existing behavior\n')
      run(0, 'state', 'approve', slug, '--stage', 'analysis', '--json')
      const design = ask()
      assert.equal(design.next.call, 'design')
      assert.equal(design.next.gate, 'user')
      assert.equal(state.load(root, slug).approvals.length, 1)
      assert.equal(config.consentValid(root), false)
      assert.equal(run(0, 'dashboard', '--json').totals.runs, 1)
      fs.writeFileSync(path.join(dir, '02-design.md'), '# design\n')
      fs.writeFileSync(path.join(dir, '02-tasks.json'), JSON.stringify({ tasks: [{ id: 'TASK-1', title: 't', files: ['a.js'] }] }))
      run(0, 'state', 'approve', slug, '--stage', 'design', '--json')
      assert.equal(run(0, 'request', '--host', host, '--json', '--', request).stage, 'implement')
      assert.equal(state.load(root, slug).approvals.length, 2)
    })
  }
}
