'use strict'
const fs = require('node:fs')
const path = require('node:path')

// File names and explicit dependency keys only. Never evaluate a script or follow a project link.
const markers = [
  ['pom.xml', 'Maven', 'lang-toolkit:java-coding-standards', 'mvn test'],
  ['build.gradle', 'Gradle', 'lang-toolkit:java-coding-standards'],
  ['build.gradle.kts', 'Gradle Kotlin', 'lang-toolkit:kotlin-patterns'],
  ['pytest.ini', 'pytest', 'lang-toolkit:python-testing', 'python -m pytest'],
  ['pyproject.toml', 'Python', 'lang-toolkit:python-patterns'],
  ['requirements.txt', 'Python', 'lang-toolkit:python-patterns'],
  ['go.mod', 'Go', 'lang-toolkit:golang-patterns', 'go test ./...'],
  ['Cargo.toml', 'Rust', 'lang-toolkit:rust-patterns', 'cargo test'],
  ['nest-cli.json', 'NestJS', 'lang-toolkit:nestjs-patterns'],
  ['playwright.config.ts', 'Playwright', 'qa:browser-qa'],
  ['playwright.config.js', 'Playwright', 'qa:browser-qa'],
  ['tsconfig.json', 'TypeScript', 'lang-toolkit:typescript-patterns'],
  ['Dockerfile', 'Docker', 'infra-devops:docker-patterns'],
]

function detect(root, targets = []) {
  const levels = new Set()
  for (const file of targets) {
    const parts = file.replaceAll('\\', '/').split('/').slice(0, -1)
    if (parts.some(p => !p || p === '..' || p === '.' || p.includes(':'))) continue
    let dir = root
    for (const part of parts.slice(0, 8)) {
      if (levels.size >= 32) break
      dir = path.join(dir, part)
      if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) break
      levels.add(dir)
    }
  }
  const stacks = [], warnings = []
  for (const dir of [...levels].reverse().concat(root)) {
    const scope = path.relative(root, dir) || '.'
    const stat = file => fs.lstatSync(path.join(dir, file), { throwIfNoEntry: false })
    function add(marker, stack, skill, test) {
      if (!stacks.some(s => s.scope === scope && s.stack === stack)) stacks.push({ scope, marker, stack, skill, test })
    }
    const pkg = stat('package.json')
    if (pkg?.isFile() && pkg.size <= 512 * 1024) {
      try {
        const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))
        const deps = { ...p.dependencies, ...p.devDependencies }
        const pm = stat('pnpm-lock.yaml')?.isFile() ? 'pnpm' : stat('yarn.lock')?.isFile() ? 'yarn' : 'npm'
        if (deps['@nestjs/core']) add('package.json', 'NestJS', 'lang-toolkit:nestjs-patterns')
        if (deps['@playwright/test']) add('package.json', 'Playwright', 'qa:browser-qa')
        if (deps.typescript) add('package.json', 'TypeScript', 'lang-toolkit:typescript-patterns')
        add('package.json', 'Node.js', undefined, typeof p.scripts?.test === 'string' ? pm + ' test' : undefined)
      } catch { warnings.push(scope + ': invalid package.json') }
    } else if (pkg) warnings.push(scope + ': package.json skipped (not regular or too large)')
    for (const [file, ...info] of markers) if (stat(file)?.isFile()) add(file, ...info)
  }
  return { stacks, warnings }
}
module.exports = { detect }
