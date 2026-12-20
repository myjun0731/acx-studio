'use strict'
// What may leave the machine for an external model call (design D5 "before an external send", v0.12):
// - a file whose path looks like a secret (.env*, *.pem, *.key, id_*, *credentials*, ...) is sent as its name and
//   "excluded: suspected secret" only;
// - every other text goes through runguard's secret masking (lib/mask.py -> guard/rg_mask.py) first;
// - the number of masked values is returned for the call ledger and the report.
// Fail-closed: no Python or a masking failure throws, and the caller makes no external call.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { AcxError } = require('./util.cjs')

const MASK_PY = path.join(__dirname, 'mask.py')

const SECRET_PATH = [
  /(^|\/)\.env($|\.|rc$)/i, /\.(pem|key|p12|pfx|jks|keystore|asc|gpg|kdbx)$/i, /(^|\/)id_(rsa|dsa|ecdsa|ed25519)[^/]*$/i,
  /credential/i, /secret/i, /(^|\/)\.(npmrc|pypirc|netrc|git-credentials|htpasswd)$/i, /(^|\/)\.aws\//i, /(^|\/)\.ssh\//i,
  /token[^/]*\.(json|txt|ya?ml)$/i, /service[-_]?account[^/]*\.json$/i,
]

function secretPath(p) { const s = String(p).split('\\').join('/'); return SECRET_PATH.some((r) => r.test(s)) }

// Run state, ledger copies, responses and atomic-write leftovers never leave the machine, whatever their case (Windows
// and macOS file systems ignore it) and wherever they sit.
const INTERNAL_PATH = [/(^|\/)\.(git|sdlc|acx|claude|codex)(\/|$)/i, /\.acx-[0-9a-f]{8}-[0-9a-f-]{27}$/i]
function internalPath(p) { const s = String(p).split('\\').join('/'); return INTERNAL_PATH.some((r) => r.test(s)) }

// A repository-relative path that cannot be read one way only: empty, absolute, a drive, a backslash, ".", "..", an
// empty segment, a control character or git's C quoting. Such a path is withheld, never guessed at (fail-closed).
function ambiguousPath(p) {
  if (typeof p !== 'string' || !p || p.includes('\\') || p.startsWith('/') || p.startsWith('"') || /^[A-Za-z]:/.test(p)) return true
  if (/[\u0000-\u001f\u007f]/.test(p)) return true
  return p.split('/').some((s) => s === '' || s === '.' || s === '..')
}

// Why an untracked working-tree file may not be read for export, or null: it must be a plain repository-relative path,
// not internal, a regular file (no symlink, junction or folder), inside the real repository root.
function fileRefusal(root, rel) {
  if (ambiguousPath(rel)) return 'ambiguous'
  if (internalPath(rel)) return 'internal'
  let st
  try { st = fs.lstatSync(path.join(root, rel)) } catch { return 'unreadable' }
  if (!st.isFile()) return 'not a regular file'
  try {
    const base = fs.realpathSync(root)
    const real = fs.realpathSync(path.join(root, rel))
    if (real !== path.join(base, rel)) return 'outside the repository'
  } catch { return 'unreadable' }
  return null
}

// items: [{name, text, path?, ambiguous?}] -> {items: [{name, text, masked, excluded?}], masked, excluded: [paths], withheld}
// An item with an internal or ambiguous path is dropped with its name; only the count is said.
function prepare(root, items) {
  const keep = []
  const excluded = []
  let withheld = 0
  for (const it of items) {
    if (it.ambiguous || (it.path !== undefined && (ambiguousPath(it.path) || internalPath(it.path)))) withheld++
    else if (it.path && secretPath(it.path)) excluded.push(it.path)
    else keep.push(it)
  }
  if (withheld) keep.push({ name: 'withheld', text: `${withheld} item(s) withheld: internal run files or paths that cannot be read unambiguously` })
  const py = require('./guard.cjs').pythonCommand(root)
  if (!py) throw new AcxError('no Python 3 for secret masking (fail-closed): no external call', 2)
  const r = spawnSync(py[0], py.slice(1).concat([MASK_PY]), { input: JSON.stringify({ items: keep.map((i) => ({ name: i.name, text: i.text })) }), encoding: 'utf8', timeout: 60000, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' }) })
  let out
  try { if (r.status !== 0) throw new Error((r.stderr || (r.error && r.error.message) || '').trim().slice(0, 300)); out = JSON.parse(r.stdout).items } catch (e) {
    throw new AcxError(`secret masking failed (fail-closed, no external call): ${e.message}`, 2)
  }
  if (!Array.isArray(out) || out.length !== keep.length) throw new AcxError('secret masking returned an unexpected result (fail-closed)', 2)
  const res = out.map((o) => ({ name: o.name, text: o.text, masked: o.masked }))
  for (const p of excluded) res.push({ name: p, text: `[${p}: excluded, suspected secret]`, masked: 0, excluded: true })
  return { items: res, masked: res.reduce((n, i) => n + (i.masked || 0), 0), excluded, withheld }
}

// The path of a "diff --git a/X b/X" header (the diff runs with --no-renames, so both sides are equal), or null when the
// header is quoted or does not split one way only.
function headerPath(line) {
  const rest = line.slice('diff --git '.length)
  const n = (rest.length - 5) / 2
  if (!Number.isInteger(n) || n < 1) return null
  const x = rest.slice(2, 2 + n)
  return rest === `a/${x} b/${x}` ? x : null
}

// A unified diff split into one item per file, so a secret-looking path is replaced as a whole. A part whose path cannot
// be read is marked ambiguous and withheld by prepare.
function splitDiff(diff) {
  const parts = []
  let cur = null
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const p = headerPath(line)
      cur = p === null ? { name: '(diff with an unreadable path)', ambiguous: true, lines: [] } : { name: p, path: p, lines: [] }
      parts.push(cur)
    }
    if (cur) cur.lines.push(line)
  }
  return parts.map((p) => Object.assign({ name: p.name, text: p.lines.join('\n') }, p.ambiguous ? { ambiguous: true } : { path: p.path }))
}

module.exports = { prepare, splitDiff, secretPath, internalPath, ambiguousPath, fileRefusal }
