'use strict'
// What may leave the machine for an external model (design D5, issue #26): internal run files (.sdlc/, .acx/, .git/,
// atomic-write leftovers, any case) never reach the prompt, paths that cannot be read one way only are withheld, linked
// files are not followed, secret values are masked and secret-looking files are named only; legitimate new source files
// (non-ASCII names, spaces, names that merely contain "sdlc") are still sent.
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')

const LIB = path.join(__dirname, '..', '..', 'plugins', 'sdlc', 'runner', 'lib')
const exporter = require(path.join(LIB, 'exporter.cjs'))
const cross = require(path.join(LIB, 'cross.cjs'))
const guard = require(path.join(LIB, 'guard.cjs'))

const MARK = 'INTERNAL_RUN_MARKER_7f3a'
const SECRET = 'sk-live-' + 'Zq8vW2nR5tY7uI9oP3aS6dF1gH4jK0lX'

function sh(dir, args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd: dir, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

function write(root, rel, text) {
  const f = path.join(root, rel)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, text)
}

// A repository at a base commit, with tracked and untracked changes after it. No info/exclude for .sdlc/ or .acx/:
// the export must not rely on it (the Codex sandbox may fail to write it, a .gitignore may re-include them).
function repo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acx-export-')))
  sh(root, ['init', '-q'])
  write(root, 'src/slug.js', 'module.exports = 1\n')
  write(root, '.acx/tracked.txt', 'base\n')
  sh(root, ['add', '-A'])
  sh(root, ['commit', '-qm', 'base'])
  const baseRef = sh(root, ['rev-parse', 'HEAD'])
  write(root, 'src/slug.js', `module.exports = 2\nconst API_KEY = "${SECRET}"\n`)
  write(root, '.acx/tracked.txt', `${MARK} tracked\n`)
  // internal run files, in odd case and nested
  write(root, '.Sdlc/m/run/calls/c1.json', `{"m":"${MARK}"}`)
  write(root, '.ACX/env.json', MARK)
  write(root, 'pkg/.sdlc/x.md', MARK)
  write(root, `src/slug.js.acx-${crypto.randomUUID()}`, MARK)
  // legitimate new source files
  write(root, 'src/new.js', 'exports.fresh = true // NEW_SOURCE_OK\n')
  write(root, 'src/새 파일.js', 'exports.k = 1 // KOREAN_NAME_OK\n')
  write(root, 'docs/sdlc-notes.md', 'about the sdlc plugin // SDLC_WORD_OK\n')
  write(root, '.env', `DB_PASSWORD=${SECRET}\n`)
  return { root, st: { dir: '.Sdlc/m', baseRef } }
}

const joined = (items) => items.map((i) => `${i.name}\n${i.text}`).join('\n')

test('cross review input: internal run files are withheld, legitimate new files are kept', () => {
  const { root, st } = repo()
  const items = cross.items(root, st)
  const all = joined(items)
  assert.ok(!all.includes(MARK), 'an internal run file reached the export input')
  assert.ok(!/\.acx-[0-9a-f]{8}-/i.test(all), 'an atomic-write leftover was named')
  for (const ok of ['NEW_SOURCE_OK', 'KOREAN_NAME_OK', 'SDLC_WORD_OK', 'module.exports = 2']) assert.ok(all.includes(ok), ok)
  assert.ok(items.some((i) => i.name === 'src/새 파일.js (new file)' && i.path === 'src/새 파일.js'))
  const w = items.find((i) => i.name === 'withheld')
  assert.ok(w && /^5 path/.test(w.text), w && w.text) // tracked .acx, .Sdlc, .ACX, pkg/.sdlc, leftover
})

test('a linked untracked file is not followed, inside or outside the repository', (t) => {
  const { root, st } = repo()
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acx-outside-')), 'id.txt')
  fs.writeFileSync(outside, `${MARK} outside`)
  try {
    fs.symlinkSync(outside, path.join(root, 'src', 'link-out.txt'))
    fs.symlinkSync(path.join(root, '.Sdlc', 'm', 'run', 'calls', 'c1.json'), path.join(root, 'src', 'link-in.json'))
  } catch (e) { t.skip(`no symlinks here (${e.code})`); return }
  const items = cross.items(root, st)
  assert.ok(!joined(items).includes(MARK))
  const left = items.find((i) => i.name.startsWith('files left out'))
  assert.ok(left && left.text.includes('src/link-out.txt') && left.text.includes('src/link-in.json'))
})

test('path classification: internal, ambiguous and legitimate paths', () => {
  for (const p of ['.sdlc/m/state.json', '.SDLC/m/x', '.acx/a', 'a/.Acx/b', '.git/config', `x.js.acx-${crypto.randomUUID()}`]) assert.ok(exporter.internalPath(p), p)
  for (const p of ['.github/workflows/ci.yml', '.gitignore', 'src/sdlc/x.js', 'acx.config.json', 'docs/.acx-notes.md']) assert.ok(!exporter.internalPath(p), p)
  for (const p of ['', '/etc/passwd', 'C:/x', 'a\\b', '../x', 'a/../b', 'a//b', './a', '"a\\303\\251.js"', 'a\nb', 'a\tb', 'dir/']) assert.ok(exporter.ambiguousPath(p), JSON.stringify(p))
  for (const p of ['src/new.js', 'src/새 파일.js', 'a b/c d.txt', 'x b/x']) assert.ok(!exporter.ambiguousPath(p), p)
})

test('splitDiff: one item per file; a quoted or unsplittable header is marked ambiguous and its body kept apart', () => {
  const diff = [
    'diff --git a/src/a.js b/src/a.js', '+ok-a',
    'diff --git "a/src/\\303\\251.env" "b/src/\\303\\251.env"', `+DB=${SECRET}`,
    'diff --git a/x b/x b/x b/x', '+odd-but-unique',
    'diff --git a/one b/two', '+renamed?',
  ].join('\n')
  const parts = exporter.splitDiff(diff)
  assert.deepEqual(parts.map((p) => [p.name, p.path, !!p.ambiguous]), [
    ['src/a.js', 'src/a.js', false], ['(diff with an unreadable path)', undefined, true], ['x b/x', 'x b/x', false], ['(diff with an unreadable path)', undefined, true],
  ])
  assert.ok(!parts[0].text.includes(SECRET), 'a quoted part leaked into the previous file')
})

test('prepare: internal and ambiguous items never reach masking output; secrets masked; secret paths named only', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-prep-'))
  if (!guard.pythonCommand(root)) { t.skip('no Python 3'); return }
  const r = exporter.prepare(root, [
    { name: 'src/a.js', path: 'src/a.js', text: `const k = "${SECRET}"` },
    { name: '.sdlc/m/state.json', path: '.sdlc/m/state.json', text: MARK },
    { name: 'odd', path: '../outside', text: MARK },
    { name: '(diff with an unreadable path)', ambiguous: true, text: MARK },
    { name: '.env', path: '.env', text: SECRET },
    { name: 'analysis', text: 'no path, kept' },
  ])
  const all = joined(r.items)
  assert.ok(!all.includes(MARK) && !all.includes(SECRET))
  assert.equal(r.withheld, 3)
  assert.deepEqual(r.excluded, ['.env'])
  assert.ok(r.masked >= 1)
  assert.ok(all.includes('no path, kept'))
})
