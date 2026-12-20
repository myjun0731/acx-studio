'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')

class AcxError extends Error {
  constructor(message, code = 1) { super(message); this.code = code }
}

function git(cwd, args, opts = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 30000, windowsHide: true })
  if (r.error || r.status !== 0) {
    if (opts.allowFail) return null
    throw new AcxError(`git ${args.join(' ')} failed: ${(r.stderr || (r.error && r.error.message) || '').trim()}`)
  }
  return r.stdout.replace(/\r?\n$/, '')
}

function repoRoot(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true })
  if (!top) throw new AcxError(`not inside a git repository: ${cwd}`, 2)
  return path.resolve(top)
}

// A path inside the git directory (worktree-aware): .git/acx/..., info/exclude.
function gitPath(root, rel) {
  const p = git(root, ['rev-parse', '--git-path', rel])
  return path.resolve(root, p)
}

function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') }

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch (e) { throw new AcxError(`cannot read ${p}: ${e.message}`) }
}

// Write through a temporary file in the same directory, then rename: readers never see a half-written file.
function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, p)
}

function writeJsonAtomic(p, obj) { writeAtomic(p, JSON.stringify(obj, null, 2) + '\n') }

function now() { return new Date().toISOString() }

// The host of the session running this command (design D5: a run may move between hosts, so each step records who did it
// and cross review asks the other family of that session, not of the session that started the run). Claude Code sets
// CLAUDECODE=1 for its commands, Codex sets CODEX_* variables; both or neither: unknown, and the caller falls back.
function detectHost(env = process.env) {
  const claude = env.CLAUDECODE === '1'
  const codex = Object.keys(env).some((k) => /^CODEX_/.test(k))
  return claude === codex ? null : claude ? 'claude' : 'codex'
}

function sessionHost(st, explicit) { return explicit || detectHost() || (st && st.host) || 'cli' }

module.exports = { detectHost, sessionHost, AcxError, git, repoRoot, gitPath, sha256File, readJson, writeAtomic, writeJsonAtomic, now }
