'use strict'
// Cross review (design D5, decision 2026-12-13): the review step is judged by the session and by the other model family
// (a Codex session asks Claude through claude-cli, a Claude session asks GPT through codex-cli). The runner makes the
// external call itself when the review result is recorded, so both hosts share it. A vote counts as cross review only
// when its callId is in an intact ledger whose "done" row matches the stored response (output hash), the adapter and a
// family other than the host's; otherwise it is "cross review (unverified)". The fallback rules of D5 give "single".
const fs = require('node:fs')
const path = require('node:path')
const { git } = require('./util.cjs')
const ledger = require('./ledger.cjs')
const external = require('./external.cjs')
const adapters = require('./adapters.cjs')

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['verdict', 'summary', 'findings'],
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail'] },
    summary: { type: 'string' },
    findings: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['severity', 'file', 'title', 'detail'], properties: { severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] }, file: { type: 'string' }, title: { type: 'string' }, detail: { type: 'string' } } } },
  },
}

const INSTRUCTIONS = 'You are the second, independent reviewer of a code change. Review the diff against the requirements and acceptance criteria of the analysis: correctness, security, missing tests, and acceptance criteria that the change does not meet. Report each problem with its severity (critical, high, medium, low), the file, a short title and the detail. verdict is "fail" when any critical or high finding is open. Answer with one JSON object that matches the given schema.'

const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|go\.sum)$|(^|\/)(node_modules|vendor|dist|build)\/|\.min\.(js|css)$|\.map$/

// git output with raw paths: NUL-separated, no C quoting, no pathspec magic, no external diff or textconv programs.
const RAW = ['-c', 'core.quotePath=false', '--literal-pathspecs']
const DIFF = ['--no-color', '--no-renames', '--no-ext-diff', '--no-textconv']
const list = (out) => (out || '').split('\0').filter(Boolean)

// What the other model sees: the analysis, the diff from baseRef (tracked) and the new untracked files. Internal run
// files (.sdlc/, .acx/, .git/, atomic-write leftovers, any case) and paths that cannot be read one way only are withheld
// and only counted; an untracked file is read only when it is a regular file inside the repository (no symlink).
function items(root, st) {
  const exporter = require('./exporter.cjs')
  const out = []
  const analysis = path.join(root, st.dir, '01-analysis.md')
  if (fs.existsSync(analysis)) out.push({ name: '01-analysis.md (requirements and acceptance criteria)', text: fs.readFileSync(analysis, 'utf8') })
  let withheld = 0
  const names = list(git(root, [...RAW, 'diff', '--name-only', '-z', '--no-renames', st.baseRef, '--'], { allowFail: true }))
  const skipped = []
  const keep = []
  for (const n of names) {
    if (exporter.ambiguousPath(n) || exporter.internalPath(n)) withheld++
    else if (GENERATED.test(n)) skipped.push(n)
    else keep.push(n)
  }
  if (keep.length) out.push(...exporter.splitDiff(git(root, [...RAW, 'diff', ...DIFF, st.baseRef, '--', ...keep]) || ''))
  const untracked = list(git(root, [...RAW, 'ls-files', '-z', '--others', '--exclude-standard'], { allowFail: true }))
  for (const f of untracked) {
    const why = exporter.fileRefusal(root, f)
    if (why === 'ambiguous' || why === 'internal') { withheld++; continue }
    if (why || GENERATED.test(f)) { skipped.push(f); continue }
    let text
    try { const b = fs.readFileSync(path.join(root, f)); if (b.length > 256 * 1024 || b.includes(0)) { skipped.push(f); continue } text = b.toString('utf8') } catch { skipped.push(f); continue }
    out.push({ name: `${f} (new file)`, path: f, text })
  }
  if (skipped.length) out.push({ name: 'files left out (generated, vendored, binary, large, linked or unreadable)', text: skipped.join('\n') })
  if (withheld) out.push({ name: 'withheld', text: `${withheld} path(s) withheld: internal run files or paths that cannot be read unambiguously` })
  return out
}

// -> {mode: 'cross', vote, unresolvedHigh} | {mode: 'single', reason}
function run(root, slug, st, adapter, o = {}) {
  const scope = items(root, st)
  const scopeHash = ledger.sha(JSON.stringify([st.baseRef, st.revision, scope]))
  const r = external.send(root, st, { slug, step: 'review', purpose: 'cross-review', adapter, items: scope, instructions: INSTRUCTIONS, schema: SCHEMA, exec: o.exec })
  if (!r.ok) return { mode: 'single', reason: `cross review not possible: ${r.reason}`, callId: r.callId }
  const findings = Array.isArray(r.content.findings) ? r.content.findings : []
  const high = findings.filter((f) => f && (f.severity === 'critical' || f.severity === 'high')).length
  const vote = { scopeHash, reviewer: adapter, family: adapters.FAMILY[adapter], callId: r.callId, verdict: r.content.verdict, unresolvedHigh: high, findings: findings.length, masked: r.masked, excluded: r.excluded.length, usd: r.usd }
  return { mode: 'cross', vote, unresolvedHigh: high }
}

function hostFamily(host) { return host === 'claude' ? 'claude' : 'gpt' }

// Check every external vote of the run against the ledger: -> [{callId, status: 'cross'|'cross-unverified', reason?}]
function verifyVotes(root, slug, st) {
  const chain = ledger.verify(root, slug)
  const calls = ledger.calls(ledger.rows(root), slug)
  const out = []
  for (const h of st.history) {
    for (const v of (h.votes || [])) {
      if (!v.callId) continue
      const reasons = []
      if (!chain.ok) reasons.push(`ledger: ${chain.problems[0]}`)
      const c = calls.get(v.callId)
      if (!c || !c.done) reasons.push('no finished call with this callId in the ledger')
      else {
        if (!c.done.ok) reasons.push('the call failed')
        if (c.done.adapter !== v.reviewer) reasons.push('adapter differs from the ledger')
        if (!c.done.requestId) reasons.push('no service request id')
        const f = external.responseFile(root, slug, v.callId)
        const text = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null
        if (!text || ledger.sha(text) !== c.done.outputHash) reasons.push('stored response does not match the ledger output hash')
      }
      if (adapters.FAMILY[v.reviewer] === hostFamily(h.host || st.host)) reasons.push('same model family as the session')
      out.push(reasons.length ? { callId: v.callId, status: 'cross-unverified', reason: reasons.join('; ') } : { callId: v.callId, status: 'cross' })
    }
  }
  return out
}

// Compare the actual review input, not a role assignment. Never return source text.
function summary(root, slug, st) {
  if (st.dir !== '.sdlc/' + slug || !/^[a-f0-9]{40,64}$/.test(st.baseRef)) throw Error('Invalid scope')
  const rows = st.history.filter(h => h.review)
  if (!rows.length) return []
  const checks = verifyVotes(root, slug, st)
  const scope = items(root, st)
  const current = ledger.sha(JSON.stringify([st.baseRef, st.revision, scope]))
  return rows.map(h => {
    const v = h.votes?.find(x => x.callId)
    const verified = v && checks.some(c => c.callId === v.callId && c.status === 'cross')
    const partial = v?.masked || v?.excluded || scope.some(i => /^(withheld|files left out)/.test(i.name))
    const status = !v ? 'single' : !verified || !v.scopeHash ? 'unverified' :
      v.scopeHash !== current ? 'stale' : partial ? 'partial' : h.disagreement ? 'disagree' :
      v.verdict !== 'pass' || v.unresolvedHigh || h.verdictMismatch ? 'issues' : 'ledger-confirmed'
    return { status, host: h.host === 'claude' ? 'Claude Code' : h.host === 'codex' ? 'Codex' : 'session',
      peer: v?.reviewer === 'claude-cli' ? 'Claude Code' : v?.reviewer === 'codex-cli' ? 'Codex' : '—',
      verdict: ['pass','fail'].includes(v?.verdict) ? v.verdict : 'unknown',
      session: h.votes?.[0]?.unresolvedHigh, current: current.slice(0,12) }
  })
}

module.exports = { summary, run, items, verifyVotes, SCHEMA }
