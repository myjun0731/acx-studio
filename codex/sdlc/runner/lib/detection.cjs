'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { inventory, testPath } = require('./impact.cjs')
const { runNodeTests, summarize } = require('./collect.cjs')
const { AcxError } = require('./util.cjs')

const flips = { '>=': '>', '<=': '<', '>': '>=', '<': '<=', '===': '!==', '!==': '===', true: 'false', false: 'true' }
function mutate(line) {
  // Only simple return expressions, never loop conditions, comments or string literals.
  const m = /^(\s*(?:return\s+|(?:export\s+)?const\s+\w+\s*=\s*\([^)]*\)\s*=>\s*)(?:[\w.]+\s*)?)(===|!==|>=|<=|>|<|true\b|false\b)(\s*[\w.]*\s*;?\s*)$/.exec(line)
  return m && { replacement: m[1] + flips[m[2]] + m[3], from: m[2], to: flips[m[2]] }
}

// Only literal, relative JSON imports in the Git inventory are eligible. Do not
// mount node_modules or copy unreferenced project data into a test snapshot.
function environment(root, files, skipped) {
  const { git } = require('./util.cjs')
  const { fileRefusal, secretPath } = require('./exporter.cjs')
  const { isBuiltin } = require('node:module')
  const available = new Set(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0'))
  const packages = new Set()
  const fixtures = []
  const omitted = []
  const seen = new Set()
  let bytes = 0
  for (const [name, text] of files) {
    bytes += Buffer.byteLength(text)
    if (!/\.[cm]?js$/.test(name)) continue
    for (const m of text.matchAll(/\b(?:require\s*\(\s*|import\s*\(?\s*|from\s*)['"]([^'"\r\n]+)['"]/g)) {
      const ref = m[1]
      if (!ref.startsWith('.')) {
        if (!isBuiltin(ref) && /^(?:@[\w.-]+\/)?[\w.-]+(?:\/|$)/.test(ref)) {
          packages.add(ref.split('/').slice(0, ref.startsWith('@') ? 2 : 1).join('/'))
        }
      } else if (/^\.\.?\//.test(ref) && ref.endsWith('.json')) {
        seen.add(path.posix.join(path.posix.dirname(name), ref))
      }
    }
  }
  for (const name of seen) {
    if (files.has(name)) continue
    if (!available.has(name) || secretPath(name) || /(^|\/)(node_modules|dist|vendor|build)\//i.test(name) ||
        fileRefusal(root, name)) { omitted.push({ reason: 'unavailable-or-excluded' }); continue }
    const file = path.join(root, name)
    const size = fs.statSync(file).size
    if (size > 524288 || bytes + size > 33554432) { omitted.push({ file: name, reason: 'size' }); continue }
    const text = fs.readFileSync(file, 'utf8')
    try { JSON.parse(text) } catch { omitted.push({ file: name, reason: 'invalid-json' }); continue }
    files.set(name, text)
    bytes += size
    fixtures.push(name)
  }
  return { fixtures, omitted, externalImports: [...packages].sort(), skippedFiles: skipped.length,
    nodeModulesCopied: false, maxFileBytes: 524288, maxTotalBytes: 33554432 }
}

function measure(root, base, limit = 10) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw new AcxError('limit must be 1..30', 2)
  if (require('./guard.cjs').check(root, 'node --test').decision !== 'allow') throw new AcxError('test policy refused node --test', 2)
  const { files, changed, lines, skipped } = inventory(root, base)
  const tests = [...files.keys()].filter(f => changed.has(f) && testPath.test(f) && /\.[cm]?js$/.test(f))
  const cases = []
  let candidates = 0
  for (const [file, indexes] of lines) {
    if (!/\.[cm]?js$/.test(file)) continue
    const input = files.get(file).split('\n')
    for (const i of indexes) {
      const flip = mutate(input[i])
      if (!flip) continue
      candidates++
      if (cases.length < limit) cases.push({ file, line: i + 1, ...flip })
    }
  }
  const report = { base, tests, candidates, skipped, detected: 0, survived: 0, invalid: 0, rate: null, mutations: [],
    status: !tests.length ? 'no-tests' : 'no-candidates', control: null, environment: environment(root, files, skipped),
    limit, attempted: 0, valid: 0, untested: candidates, truncated: candidates > limit }
  if (!tests.length || !cases.length) return { ...report, reason: !tests.length ? 'no changed Node tests' : 'no supported changes' }
  function run(change) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-mutation-'))
    try {
      for (const [name, text] of files) {
        const dest = path.resolve(tmp, name)
        if (!dest.startsWith(tmp + path.sep)) throw new AcxError('unsafe snapshot path', 2)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        let body = text
        if (name === change?.file) {
          const parts = text.split('\n')
          parts[change.line - 1] = change.replacement
          body = parts.join('\n')
        }
        fs.writeFileSync(dest, body)
      }
      let raw
      try { raw = runNodeTests(tmp, tests.map(t => './' + t)) } catch (err) {
        if (!(err instanceof AcxError)) throw err
        return { error: 'runner-error', exit: null }
      }
      const summary = summarize(tmp, raw)
      const count = raw.events.filter(e => e.type === 'test' && !e.skip && !e.todo).length
      const ambiguous = count !== summary.tests.size + summary.loadFailed.size
      return { ...summary, exit: raw.exit, ambiguous }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  }
  const control = run()
  const problem = control.error || (control.loadFailed.size ? 'load-failed' : control.ambiguous ? 'duplicate-test-names'
    : control.exit !== 0 || [...control.tests.values()].some(t => !t.ok) ? 'test-failed'
    : !control.tests.size ? 'no-runnable-tests' : null)
  report.control = { exit: control.exit, tests: control.tests?.size ?? 0, problem, loadFailed: [...(control.loadFailed || [])] }
  if (problem) {
    report.status = 'control-failed'
    report.reason = 'Changed tests must pass in the isolated snapshot. Check skipped files, JSON fixtures and external imports.'
    return report
  }
  for (const item of cases) {
    const result = run(item)
    report.attempted++
    report.untested--
    const matching = !result.error && !result.ambiguous && control.tests.size === result.tests.size && [...control.tests.keys()].every(k => result.tests.has(k))
    const caught = result.error ? [] : [...result.tests.values()].filter(t => t.kind === 'assert').map(t => t.name)
    let outcome = 'invalid'
    if (matching && !result.loadFailed.size && ![...result.tests.values()].some(t => t.kind === 'error')) {
      if (result.exit === 0 && !caught.length) outcome = 'survived'
      if (result.exit === 1 && caught.length) outcome = 'detected'
    }
    report[outcome]++
    const { file, line, from, to } = item
    const reason = outcome !== 'invalid' ? null : result.error || (result.loadFailed.size ? 'load-failed'
      : !matching ? 'test-set-changed' : 'execution-error')
    report.mutations.push({ file, line, from, to, outcome, caught, reason })
  }
  const valid = report.detected + report.survived
  report.valid = valid
  report.status = !valid ? 'no-valid-mutations' : report.invalid || report.truncated || skipped.length ? 'partial' : 'measured'
  if (valid) report.rate = report.detected / valid
  return report
}
module.exports = { measure, mutate }
