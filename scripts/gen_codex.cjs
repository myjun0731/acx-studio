#!/usr/bin/env node
// Generate the Codex side of the acx marketplace from the Claude source tree (design D3, M1 outcome in chapter 12).
//
//   node scripts/gen_codex.cjs           write the generated files
//   node scripts/gen_codex.cjs --check   exit 1 when the generated files on disk differ from a fresh generation
//
// Source of truth: .claude-plugin/marketplace.json, plugins/<p>/.claude-plugin/plugin.json and each skill's
// `metadata.hosts` (scripts/hosts.py). Per plugin with at least one Codex skill:
//   (a) every skill is for Codex and none has codex.md -> plugins/<p>/.codex-plugin/plugin.json only
//   (b) otherwise -> codex/<p>/ : manifest, plugin-level files Codex can use, Codex skills only, codex.md merged
// Generated outputs: .agents/plugins/marketplace.json, plugins/*/.codex-plugin/plugin.json, codex/**.
// Node 24, no external packages.
'use strict'
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const CHECK = process.argv.includes('--check')
// Plugin-level entries Codex cannot use (D6); everything else at the plugin root is copied in case (b).
const CLAUDE_ONLY_ENTRIES = new Set(['.claude-plugin', '.codex-plugin', 'skills', 'agents', 'commands', 'hooks', 'workflows'])
// Plugins Codex does not get: allinone (Claude dependencies; Codex allinone is on hold) and plugins without skills.
const SKIP = new Set(['allinone'])

const read = (p) => fs.readFileSync(p, 'utf8')
const json = (p) => JSON.parse(read(p))
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/')
const fmt = (o) => JSON.stringify(o, null, 2) + '\n'

function hostsOf(skillMd) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(read(skillMd))
  if (!m) throw new Error(`${rel(skillMd)}: no front matter`)
  const h = /^metadata:[ \t]*\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+hosts:[ \t]*\[([^\]]*)\]/m.exec(m[1])
  if (!h) throw new Error(`${rel(skillMd)}: metadata.hosts missing (run python scripts/hosts.py)`)
  return h[1].split(',').map((s) => s.trim()).filter(Boolean)
}

function walk(dir) {
  const out = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === '__pycache__' || e.name.endsWith('.pyc')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...walk(p))
    else if (e.isFile()) out.push(p)
  }
  return out
}

function generate() {
  const files = new Map() // relative path -> Buffer|string
  const market = json(path.join(ROOT, '.claude-plugin', 'marketplace.json'))
  const entries = []
  const summary = []
  for (const { name } of market.plugins) {
    if (SKIP.has(name)) continue
    const dir = path.join(ROOT, 'plugins', name)
    const manifest = json(path.join(dir, '.claude-plugin', 'plugin.json'))
    const skillsDir = path.join(dir, 'skills')
    const skills = fs.existsSync(skillsDir)
      ? fs.readdirSync(skillsDir).sort().filter((s) => fs.existsSync(path.join(skillsDir, s, 'SKILL.md')))
      : []
    const codexSkills = skills.filter((s) => hostsOf(path.join(skillsDir, s, 'SKILL.md')).includes('codex'))
    if (!codexSkills.length) { summary.push(`${name}: no Codex skills`); continue }
    const overlays = codexSkills.filter((s) => fs.existsSync(path.join(skillsDir, s, 'codex.md')))
    const codexManifest = { name, version: manifest.version, description: manifest.description, skills: './skills/' }
    let source
    if (codexSkills.length === skills.length && !overlays.length) {
      files.set(`plugins/${name}/.codex-plugin/plugin.json`, fmt(codexManifest))
      source = `./plugins/${name}`
      summary.push(`${name}: (a) ${codexSkills.length} skills`)
    } else {
      const out = `codex/${name}`
      files.set(`${out}/.codex-plugin/plugin.json`, fmt(codexManifest))
      for (const e of fs.readdirSync(dir).sort()) {
        if (CLAUDE_ONLY_ENTRIES.has(e)) continue
        const p = path.join(dir, e)
        for (const f of fs.statSync(p).isDirectory() ? walk(p) : [p]) files.set(`${out}/${rel(f).slice(`plugins/${name}/`.length)}`, fs.readFileSync(f))
      }
      for (const s of codexSkills) {
        const sdir = path.join(skillsDir, s)
        for (const f of walk(sdir)) {
          const r = rel(f).slice(`plugins/${name}/`.length)
          if (r === `skills/${s}/codex.md`) continue
          if (r === `skills/${s}/SKILL.md` && overlays.includes(s)) {
            const merged = read(f).replace(/\s*$/, '\n') + '\n<!-- acx: merged from codex.md (Codex overlay, design D3) -->\n\n' + read(path.join(sdir, 'codex.md')).replace(/\s*$/, '\n')
            files.set(`${out}/${r}`, merged)
          } else files.set(`${out}/${r}`, fs.readFileSync(f))
        }
      }
      source = `./${out}`
      summary.push(`${name}: (b) ${codexSkills.length}/${skills.length} skills, overlays ${overlays.length}`)
    }
    entries.push({
      name,
      source: { source: 'local', path: source },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Developer Tools',
    })
  }
  files.set('.agents/plugins/marketplace.json', fmt({ name: market.name, interface: { displayName: market.name }, plugins: entries }))
  return { files, summary }
}

function onDisk() {
  // Every file the generator owns: under codex/, the Codex marketplace, and plugins/*/.codex-plugin/plugin.json.
  const out = new Set()
  if (fs.existsSync(path.join(ROOT, 'codex'))) for (const f of walk(path.join(ROOT, 'codex'))) out.add(rel(f))
  const m = path.join(ROOT, '.agents', 'plugins', 'marketplace.json')
  if (fs.existsSync(m)) out.add(rel(m))
  for (const p of fs.readdirSync(path.join(ROOT, 'plugins'))) {
    const f = path.join(ROOT, 'plugins', p, '.codex-plugin', 'plugin.json')
    if (fs.existsSync(f)) out.add(rel(f))
  }
  return out
}

function main() {
  const { files, summary } = generate()
  const existing = onDisk()
  const changed = []
  for (const [r, content] of files) {
    const p = path.join(ROOT, r)
    const want = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    if (!fs.existsSync(p) || !fs.readFileSync(p).equals(want)) changed.push(r)
  }
  const stale = [...existing].filter((r) => !files.has(r)).sort()
  if (CHECK) {
    for (const r of changed) console.log(`DIFF ${r}`)
    for (const r of stale) console.log(`STALE ${r}`)
    console.log(`[gen_codex] check: ${files.size} files, ${changed.length} differ, ${stale.length} stale`)
    process.exit(changed.length || stale.length ? 1 : 0)
  }
  for (const r of stale) fs.rmSync(path.join(ROOT, r))
  for (const r of changed) {
    const p = path.join(ROOT, r)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    const c = files.get(r)
    fs.writeFileSync(p, Buffer.isBuffer(c) ? c : Buffer.from(c, 'utf8'))
  }
  // Drop empty directories left under codex/ by removed files.
  const prune = (d) => {
    if (!fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) prune(path.join(d, e.name))
    if (!fs.readdirSync(d).length) fs.rmdirSync(d)
  }
  prune(path.join(ROOT, 'codex'))
  for (const line of summary) console.log(`  ${line}`)
  console.log(`[gen_codex] wrote ${changed.length}, removed ${stale.length}, total ${files.size} generated files`)
}

main()
