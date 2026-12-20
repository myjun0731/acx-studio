'use strict'
// `acx demo --dir <path>`: the example repository of the M3a completion criteria (design 6, M3a). agt `demo` was a fixed
// proposal with a mock adapter; this one is a small real Node project, because criterion (1) needs a real model run.
// Nothing here calls a model: it writes the project, commits it, and prints the steps.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { AcxError } = require('./util.cjs')

const FILES = {
  'package.json': JSON.stringify({ name: 'acx-demo', version: '1.0.0', private: true, description: 'acx example repository (sdlc runner demo)', main: 'src/slug.js', files: ['src/'], scripts: { test: 'node --test' }, license: 'MIT' }, null, 2) + '\n',
  'src/slug.js': `'use strict'
// Turns a title into a URL slug: lower case, ASCII letters and digits, words joined by "-".
function slugify(text) {
  return String(text)
    .normalize('NFKD')
    .replace(/[\\u0300-\\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

module.exports = { slugify }
`,
  'test/slug.test.js': `'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { slugify } = require('../src/slug.js')

test('lower-cases and joins words', () => {
  assert.strictEqual(slugify('Hello World'), 'hello-world')
})

test('drops accents and punctuation', () => {
  assert.strictEqual(slugify('Crème brûlée, again!'), 'creme-brulee-again')
})

test('trims separators at both ends', () => {
  assert.strictEqual(slugify('  --Hi--  '), 'hi')
})
`,
  'acx.config.json': JSON.stringify({ budget: 12000, limit: 2, policy: { localOnly: true }, crossReview: { enabled: true, allowExternal: false } }, null, 2) + '\n',
  'REQUEST.md': `# Request

Add an optional \`maxLength\` to \`slugify(text, { maxLength })\`. A longer slug is cut at the last "-" that keeps it within
\`maxLength\` (a single word longer than \`maxLength\` is cut hard), and never ends with "-". Without the option nothing changes.
`,
  'README.md': `# acx demo

A small Node project for the acx sdlc runner (design M3a completion criteria). Tests: \`npm test\` (\`node --test\`).

## Run 1: Claude to Codex (criterion 1)

1. In Claude Code, run the sdlc pipeline with the request in \`REQUEST.md\`, and approve the analysis and the design.
   The pipeline records both approvals with \`acx state approve\`.
2. Stop after the design approval. In a Codex session in this folder, run the remaining steps with the runner:

   \`\`\`
   node <sdlc plugin>/runner/acx.cjs run <slug>      # writes .sdlc/<slug>/run/handoff/<step>.md, exit 3
   # the session does the step, writes <step>.result.json
   node <sdlc plugin>/runner/acx.cjs resume <slug>   # records it (test: the runner runs the test gate) and prints the next call
   \`\`\`

   Repeat until \`acx next <slug>\` says \`end\`. \`.sdlc/<slug>/state.json\` history records the role and adapter of each step.
3. \`node <sdlc plugin>/runner/acx.cjs validate <slug>\` checks every artifact against the contract schemas.

## Counter-examples (criteria 3, 6)

- Delete one of the three tests in \`test/slug.test.js\` during implement: the test gate fails ("tests removed without a KEEP exception").
- Change \`testCmd\` in \`.sdlc/<slug>/02-tasks.json\` after the design approval: \`acx run\` refuses ("testCmd differs from the approved command").
- \`node <sdlc plugin>/runner/acx.cjs guard -- git push --force\` is refused by the runguard policy.

## Commit exclusion (criterion 4)

After any step, \`git add -A && git status --short\` lists nothing under \`.sdlc/\` or \`.acx/\`, and \`npm pack --dry-run\` lists only \`src/\`,
\`package.json\` and \`README.md\`.
`,
}

function run(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
  if (r.status !== 0) throw new AcxError(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`)
}

function create(dir) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new AcxError(`${dir} is not empty`, 2)
  for (const [rel, text] of Object.entries(FILES)) {
    const p = path.join(dir, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, text)
  }
  run(dir, ['init', '--quiet', '-b', 'main'])
  // identity local to the demo repository only
  run(dir, ['config', 'user.name', 'acx demo'])
  run(dir, ['config', 'user.email', 'demo@example.invalid'])
  run(dir, ['add', '-A'])
  run(dir, ['commit', '--quiet', '-m', 'acx demo: slugify with tests'])
  const text = [`created the acx example repository in ${dir}`, 'request: REQUEST.md, steps: README.md', 'tests: npm test (node --test), 3 passing'].join('\n')
  return { ok: true, dir, files: Object.keys(FILES), text }
}

module.exports = { create, FILES }
