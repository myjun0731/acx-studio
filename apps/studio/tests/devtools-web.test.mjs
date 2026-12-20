import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL, fileURLToPath} from 'node:url'
import {transform} from 'esbuild'

// DevTools.tsx의 순수 함수만 검증한다. 컴파일 결과는 임시 디렉터리에 두고 저장소에는 쓰지 않는다.
const here = path.dirname(fileURLToPath(import.meta.url))
const src = path.join(here, '..', 'src', 'web', 'DevTools.tsx')
const req = createRequire(path.join(here, '..', 'package.json'))

async function load() {
  const code = fs.readFileSync(src, 'utf8').replace(/^import '\.\/[\w]+\.css'\s*$/gm, '')
  const out = await transform(code, {loader: 'tsx', jsx: 'automatic', format: 'esm', target: 'es2022'})
  const js = out.code
    .replace(/from "react\/jsx-runtime"/g, `from ${JSON.stringify(pathToFileURL(req.resolve('react/jsx-runtime')).href)}`)
    .replace(/from "react"/g, `from ${JSON.stringify(pathToFileURL(req.resolve('react')).href)}`)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-devtools-web-'))
  const file = path.join(dir, 'DevTools.mjs')
  fs.writeFileSync(file, js)
  try { return await import(pathToFileURL(file).href) }
  finally { fs.rmSync(dir, {recursive: true, force: true}) }
}

const D = await load()

test('only the five fixed actions are offered', () => {
  assert.deepEqual(D.ACTIONS.map(a => a.key), ['status', 'diff', 'test', 'diagnostics', 'help'])
})

test('responses are validated before rendering', () => {
  const ok = {action: 'status', ok: true, command: 'git status', exitCode: 0, timedOut: false, truncated: false, ms: 12, output: ''}
  assert.equal(D.isResult(ok), true)
  assert.equal(D.isResult({...ok, action: 'shell'}), false)
  assert.equal(D.isResult({...ok, output: 1}), false)
  assert.equal(D.isResult(null), false)
})

test('line classes color diff, status and diagnostics without changing text', () => {
  assert.equal(D.lineClass('diff', '+added'), 'dt-add')
  assert.equal(D.lineClass('diff', '-gone'), 'dt-del')
  assert.equal(D.lineClass('diff', '+++ b/a.ts'), 'dt-meta')
  assert.equal(D.lineClass('diff', '@@ -1 +1 @@'), 'dt-hunk')
  assert.equal(D.lineClass('status', '?? new.ts'), 'dt-new')
  assert.equal(D.lineClass('status', ' D old.ts'), 'dt-del')
  assert.equal(D.lineClass('diagnostics', 'a.ts:1:2 error TS2322: x'), 'dt-err')
  assert.equal(D.lineClass('test', 'not ok 1 - x'), 'dt-err')
  assert.equal(D.lineClass('help', '+x'), '')
})

test('summary and clipping stay bounded', () => {
  const base = {action: 'test', ok: false, command: 'npm test', exitCode: null, timedOut: true, truncated: false, ms: 1500, output: ''}
  assert.equal(D.summary(base), '시간 초과 · 1.5초')
  assert.equal(D.summary({...base, action: 'diagnostics', timedOut: false, exitCode: 2, diagnostics: [{}], hidden: 1}), '종료 코드 2 · 1.5초 · 진단 1 · 숨김 1')
  const big = D.clip('x\n'.repeat(D.OUTPUT_LINES + 10))
  assert.equal(big.lines.length, D.OUTPUT_LINES)
  assert.equal(big.clipped, 11)
})
