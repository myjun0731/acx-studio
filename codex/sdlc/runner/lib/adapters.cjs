'use strict'
// External model adapters (design D5): claude-cli (agt dispatch.cjs absorbed) and codex-cli (new, same shape).
// Both get one prompt built from masked content (lib/exporter.cjs) and answer one JSON object that matches a schema.
// - claude-cli: `claude -p --output-format json --tools "" --strict-mcp-config --disable-slash-commands --no-session-persistence
//   --system-prompt <short> --json-schema <schema> --max-budget-usd <perCallUSD>` in an
//   empty temporary folder (no tools, no project settings); cost and session id come from its JSON result.
// - codex-cli: `codex exec --sandbox read-only --ephemeral --output-schema <file> --json -o <file> -` in an empty temporary
//   folder; the thread id and token use come from its event stream. Codex reports no dollar cost: the ledger then
//   charges the full per-call limit.
// No shell is used: on Windows the npm .cmd wrapper is read to find the program it starts.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')

const PROGRAM = { 'claude-cli': 'claude', 'codex-cli': 'codex' }
const FAMILY = { 'claude-cli': 'claude', 'codex-cli': 'gpt' }
const TIMEOUT_MS = 10 * 60 * 1000

// name -> {command, prefix: [...args before ours], path} or null
function resolve(name, env = process.env) {
  const dirs = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : ['']
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, name + e)
      let st
      try { st = fs.statSync(p) } catch { continue }
      if (!st.isFile()) continue
      if (process.platform === 'win32' && e === '') continue
      if (e === '.cmd') {
        // An npm wrapper names node.exe first (IF EXIST "%dp0%\node.exe" ...) and the program on its last line: take the
        // last quoted %dp0% path that is not node.exe itself.
        const all = [...fs.readFileSync(p, 'utf8').matchAll(/"%dp0%\\([^"]+\.(exe|js|cjs|mjs))"/gi)].filter((x) => !/^node\.exe$/i.test(x[1]))
        const m = all[all.length - 1]
        if (!m) continue
        const target = path.join(d, m[1])
        if (!fs.existsSync(target)) continue
        return m[2].toLowerCase() === 'exe' ? { command: target, prefix: [], path: target, dir: d } : { command: process.execPath, prefix: [target], path: target, dir: d }
      }
      return { command: p, prefix: [], path: p, dir: d }
    }
  }
  return null
}

// PATH first, then the folder `acx doctor --record` stored in .git/acx/env.json (a PATH without the npm folder)
function find(name, root) {
  const hit = resolve(name)
  if (hit || !root) return hit
  try {
    const dir = JSON.parse(fs.readFileSync(require('./util.cjs').gitPath(root, 'acx/env.json'), 'utf8')).programs[name]
    return typeof dir === 'string' ? resolve(name, { PATH: dir }) : null
  } catch { return null }
}

function fail(code, detail) { return { ok: false, failure: code, detail: detail ? String(detail).slice(0, 300) : undefined } }

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'acx-call-')) }

const SYSTEM = 'You are an independent reviewer called by a tool. Answer only with the JSON object the schema asks for, from the text you are given. You have no tools.'

function claude(o, exec = spawnSync) {
  const bin = find('claude', o.root)
  if (!bin) return fail('NOT_FOUND')
  const session = crypto.randomUUID()
  // A bare call: no tools, no MCP servers, no skills or slash commands, a short system prompt in place of the coding agent's,
  // and no saved session. The first real call without these loaded the whole user setup and reported $3.36 for a 4 KB
  // prompt (B stage, 2026-12-17): --max-budget-usd only stops between turns, so the first turn must be small.
  const args = bin.prefix.concat(['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--disable-slash-commands',
    '--no-session-persistence', '--system-prompt', SYSTEM, '--session-id', session, '--json-schema', JSON.stringify(o.schema)])
  if (o.isolated) args.push('--setting-sources', 'local')
  if (o.model) args.push('--model', o.model)
  if (o.limit) args.push('--max-budget-usd', String(o.limit))
  const cwd = tmpdir()
  try {
    const r = exec(bin.command, args, { cwd, input: o.prompt, encoding: 'utf8', timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
    const base = { binary: bin.path, session }
    if (r.error) return Object.assign(base, fail(r.error.code === 'ETIMEDOUT' ? 'TIMEOUT' : 'PROCESS', r.error.message))
    let j
    try { j = JSON.parse(r.stdout) } catch { return Object.assign(base, fail(r.status === 0 ? 'INVALID_JSON' : 'EXIT', r.stderr)) }
    const cost = Number.isFinite(j.total_cost_usd) ? j.total_cost_usd : null
    const metrics = { models: Object.keys(j.modelUsage || {}), turns: j.num_turns, input: j.usage && j.usage.input_tokens, output: j.usage && j.usage.output_tokens }
    const out = Object.assign(base, { usd: cost, metrics, requestId: j.uuid || j.session_id || null, model: metrics.models[0] || o.model || null })
    if (j.session_id !== session) return Object.assign(out, fail('SESSION_MISMATCH'))
    if (j.subtype === 'error_max_budget_usd') return Object.assign(out, fail('BUDGET'))
    if (r.status !== 0 || j.is_error || (j.subtype && j.subtype !== 'success')) return Object.assign(out, fail('STOPPED', j.result || r.stderr))
    if (!j.structured_output || typeof j.structured_output !== 'object') return Object.assign(out, fail('MISSING_CONTENT'))
    return Object.assign(out, { ok: true, content: j.structured_output })
  } finally { fs.rmSync(cwd, { recursive: true, force: true }) }
}

function codex(o, exec = spawnSync) {
  const bin = find('codex', o.root)
  if (!bin) return fail('NOT_FOUND')
  const cwd = tmpdir()
  const schemaFile = path.join(cwd, 'schema.json')
  const outFile = path.join(cwd, 'last.json')
  fs.writeFileSync(schemaFile, JSON.stringify(o.schema))
  const args = bin.prefix.concat(['exec', '--sandbox', 'read-only', '--ephemeral', '--skip-git-repo-check', '--cd', cwd, '--color', 'never', '--output-schema', schemaFile, '--json', '-o', outFile])
  if (o.isolated) args.splice(bin.prefix.length + 1, 0, '--ignore-user-config', '--ignore-rules',
    '-c', 'approvals_reviewer="auto_review"', '-c', 'features.shell_tool=false',
    '-c', 'features.multi_agent=false', '-c', 'web_search="disabled"')
  if (o.model) args.push('-m', o.model)
  args.push('-')
  try {
    const r = exec(bin.command, args, { cwd, input: o.prompt, encoding: 'utf8', timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
    const base = { binary: bin.path, usd: null }
    if (r.error) return Object.assign(base, fail(r.error.code === 'ETIMEDOUT' ? 'TIMEOUT' : 'PROCESS', r.error.message))
    let thread = null; const usage = { input: 0, output: 0 }; let failed = null
    for (const line of String(r.stdout || '').split('\n')) {
      let e
      try { e = JSON.parse(line) } catch { continue }
      if (e.type === 'thread.started') thread = e.thread_id || thread
      if (e.type === 'turn.completed' && e.usage) { usage.input += e.usage.input_tokens || 0; usage.output += e.usage.output_tokens || 0 }
      if (e.type === 'turn.failed' || e.type === 'error') failed = (e.error && e.error.message) || e.message || 'failed'
    }
    const out = Object.assign(base, { requestId: thread, session: thread, metrics: usage, model: o.model || null })
    if (failed || r.status !== 0) return Object.assign(out, fail('STOPPED', failed || r.stderr))
    if (!thread) return Object.assign(out, fail('NO_THREAD_ID'))
    let content
    try { content = JSON.parse(fs.readFileSync(outFile, 'utf8')) } catch { return Object.assign(out, fail('MISSING_CONTENT')) }
    if (!content || typeof content !== 'object') return Object.assign(out, fail('MISSING_CONTENT'))
    return Object.assign(out, { ok: true, content })
  } finally { fs.rmSync(cwd, { recursive: true, force: true }) }
}

const CALL = { 'claude-cli': claude, 'codex-cli': codex }

// Is the program there? (doctor, and the fallback rule "no adapter" of design D5). Login is found out by the call itself.
function available(adapter, root) { return !!(PROGRAM[adapter] && find(PROGRAM[adapter], root)) }

module.exports = { resolve, find, call: (adapter, o, exec) => CALL[adapter](o, exec), available, PROGRAM, FAMILY }
