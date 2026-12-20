'use strict'
// `acx doctor [--json] [--record]`: what the runner needs, and the M1 findings turned into checks (design D7, chapter 12).
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { git, gitPath, writeJsonAtomic, now } = require('./util.cjs')

function decode(buf) {
  if (!buf || !buf.length) return ''
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf)
  if (!utf8.includes('�')) return utf8
  // Korean Windows consoles print cp949 (M1 finding: mojibake in doctor output).
  try { return new TextDecoder('euc-kr').decode(buf) } catch { return utf8 }
}

function probe(cmd, args) {
  // Windows resolves .cmd shims (claude, codex) only through a shell; the arguments here are fixed literals.
  const opts = { timeout: 15000, windowsHide: true, env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' }) }
  const r = process.platform === 'win32'
    ? spawnSync([cmd, ...args].join(' '), Object.assign(opts, { shell: true }))
    : spawnSync(cmd, args, opts)
  const out = `${decode(r.stdout)}${decode(r.stderr)}`.trim().split(/\r?\n/)[0] || ''
  // A Windows Store stub exits 9009 (or prints a Store hint); count it as missing.
  const stub = r.status === 9009 || /Microsoft Store|was not found|is not recognized/i.test(out)
  return { ok: r.status === 0 && !stub, out: stub ? '' : out }
}

function python() {
  for (const [cmd, args] of [['python3', []], ['python', []], ['py', ['-3']]]) {
    const r = probe(cmd, args.concat(['-c', '"import sys;print(sys.executable, sys.version.split()[0])"']))
    const m = /^(.+?) (3\.\d+\.\d+)$/.exec(r.out)
    if (r.ok && m) return { ok: true, out: `${m[1]} (Python ${m[2]})`, exe: m[1] }
  }
  return { ok: false, out: 'not found on PATH (the Codex sandbox has none: run acx doctor --record outside it)' }
}

function enabledIn(file, re) {
  try { return re.test(fs.readFileSync(file, 'utf8')) } catch { return false }
}

function duplicates() {
  const out = []
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  const settings = path.join(claudeDir, 'settings.json')
  try {
    const en = JSON.parse(fs.readFileSync(settings, 'utf8')).enabledPlugins || {}
    const names = (m) => new Set(Object.keys(en).filter((k) => en[k] && k.endsWith('@' + m)).map((k) => k.split('@')[0]))
    const studio = names('acx-studio')
    for (const legacy of ['act', 'acx']) {
      const old = names(legacy)
      const both = [...studio].filter(n => old.has(n))
      if (both.length) out.push(`Claude: ${both.join(', ')} enabled from both ${legacy} and acx-studio. Check claude plugin list.`)
    }
  } catch { /* no settings */ }
  const codexToml = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml')
  if (enabledIn(codexToml, /@(?:act|acx)"/) && enabledIn(codexToml, /@acx-studio"/)) out.push('Codex: plugins from both a legacy marketplace and acx-studio are configured; check codex plugin list')
  return out
}

function sandboxKeys() { return Object.keys(process.env).filter((k) => /^CODEX_SANDBOX/.test(k)) }

function sandbox() {
  const keys = sandboxKeys()
  if (!keys.length) return { ok: true, out: 'not inside a Codex sandbox' }
  return { ok: true, out: `inside a Codex sandbox (${keys.map((k) => `${k}=${process.env[k]}`).join(', ')}): Python, claude and codex are usually not on PATH here` }
}

function projectMcp(root) {
  const file = path.join(root, '.mcp.json')
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return { ok: true, out: 'no project .mcp.json; live connections not probed' }
    if (!stat.isFile() || stat.size > 512 * 1024) throw new Error()
    const servers = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error()
    const entries = Object.values(servers)
    const invalid = entries.filter(s => ![s?.command, s?.url].some(v => typeof v === 'string' && v.trim())).length
    return { ok: !invalid, out: entries.length + ' configured, ' + invalid + ' invalid; live connections not probed' }
  } catch { return { ok: false, out: 'invalid or unreadable project .mcp.json' } }
}

function run(opts) {
  const checks = {
    runner: { ok: true, out: path.resolve(__dirname, '..') },
    node: { ok: Number(process.versions.node.split('.')[0]) >= 24, out: process.version },
    python: python(),
    git: probe('git', ['--version']),
    claude: probe('claude', ['--version']),
    codex: probe('codex', ['--version']),
    sandbox: sandbox(),
  }
  const warnings = duplicates()
  const cwd = opts.cwd || process.cwd()
  const top = git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true })
  const projectRoot = top ? path.resolve(top) : cwd
  const project = require('./project.cjs').detect(projectRoot, top ? [path.relative(projectRoot, path.join(cwd, '_'))] : [])
  checks.project = { ok: !project.warnings.length, out: project.stacks.map(s => s.scope + ' ' + s.stack + (s.test ? ' (' + s.test + ')' : '')).join(', ') || 'no recognized markers' }
  warnings.push(...project.warnings)
  checks.mcp = projectMcp(projectRoot)
  const config = require('./config.cjs')
  try {
    const c = config.load(projectRoot)
    checks.config = { ok: !c.problems.length, out: c.problems.length ? c.problems.length + ' invalid settings' : c.present ? 'valid' : 'defaults' }
    const enabled = c.settings.crossReview.allowExternal
    const consent = !!top && config.consentValid(projectRoot)
    const budget = !!c.settings.policy.totalUSD && !!c.settings.policy.perCallUSD
    checks.export = { ok: !enabled || (consent && budget),
      out: !enabled ? 'disabled' : !consent ? 'consent missing' : !budget ? 'budget missing' : 'consent and budget present' }
  } catch { checks.config = { ok: false, out: 'unreadable or invalid acx.config.json' } }
  const required = ['schemas/state.schema.json', 'schemas/constants.json', 'lib/routing.cjs', 'lib/mask.py', 'guard/gate.py', '../skills/acx-doctor/SKILL.md', '../skills/acx-run/SKILL.md']
  const missing = required.filter(f => !fs.existsSync(path.join(__dirname, '..', f)))
  checks.bundle = { ok: !missing.length, out: missing.length ? 'missing: ' + missing.join(', ') : 'runner files present' }
  let recorded = null
  if (opts.record) {
    const root = top
    if (!root) warnings.push('--record needs a git repository (the record goes to .git/acx/env.json)')
    else if (!checks.python.ok) warnings.push('--record: no Python found, nothing recorded')
    else {
      recorded = gitPath(path.resolve(root), 'acx/env.json')
      // the claude and codex programs found here, for runs whose PATH lacks them (design D5 decision (a), 2026-12-16)
      const programs = {}
      for (const name of ['claude', 'codex']) { const b = require('./adapters.cjs').resolve(name); if (b) programs[name] = b.dir }
      writeJsonAtomic(recorded, { python: checks.python.exe, node: process.execPath, programs, recordedAt: now() })
    }
  }
  if (top) {
    const file = gitPath(projectRoot, 'acx/env.json')
    try {
      if (!fs.existsSync(file)) checks.environment = { ok: true, out: 'not recorded; using PATH' }
      else {
        const env = JSON.parse(fs.readFileSync(file, 'utf8'))
        const valid = [env.python, env.node].every(p => typeof p === 'string' && path.isAbsolute(p) && fs.statSync(p).isFile())
        checks.environment = { ok: valid, out: valid ? 'recorded executables present' : 'stale record; rerun doctor --record' }
      }
    } catch { checks.environment = { ok: false, out: 'invalid record; rerun doctor --record' } }
  }
  for (const v of Object.values(checks)) delete v.exe
  return { tool: 'acx', version: require('../package.json').version, checks, project, warnings, recorded }
}

function print(res) {
  const lines = [`ACX-DOCTOR acx ${res.version}`]
  for (const [k, v] of Object.entries(res.checks)) lines.push(`${v.ok ? 'ok  ' : 'MISS'} ${k}: ${v.out}`)
  for (const w of res.warnings) lines.push(`WARN ${w}`)
  if (res.recorded) lines.push(`recorded ${res.recorded}`)
  return lines.join('\n') + '\n'
}

// Inside the sandbox, or only started from a Codex session? A command the user approved to run outside the sandbox still
// carries the CODEX_SANDBOX* variables (seen on Windows), so the variables alone are not enough: the sandbox keeps .git
// read-only, so a probe file written next to the call ledger tells the two apart. No variable: not in a sandbox.
function inSandbox(root) {
  if (!sandboxKeys().length) return false
  if (!root) return true
  const fs = require('node:fs')
  const path = require('node:path')
  let probe
  try {
    const dir = require('./util.cjs').gitPath(root, 'acx')
    fs.mkdirSync(dir, { recursive: true })
    probe = path.join(dir, '.write-probe')
    fs.writeFileSync(probe, '')
    return false
  } catch { return true } finally { if (probe) try { fs.rmSync(probe, { force: true }) } catch { /* gone */ } }
}

module.exports = { run, print, inSandbox, projectMcp }
