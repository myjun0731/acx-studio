import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL, fileURLToPath} from 'node:url'
import {transform} from 'esbuild'

// Editor.tsx의 순수 함수만 검증한다. 컴파일 결과는 임시 디렉터리에 두고 저장소에는 쓰지 않는다.
const here = path.dirname(fileURLToPath(import.meta.url))
const src = path.join(here, '..', 'src', 'web', 'Editor.tsx')
const req = createRequire(path.join(here, '..', 'package.json'))

async function load() {
  const code = fs.readFileSync(src, 'utf8').replace(/^import '\.\/Editor\.css'\s*$/m, '')
  const out = await transform(code, {loader: 'tsx', jsx: 'automatic', format: 'esm', target: 'es2022'})
  const js = out.code
    .replace(/from "react\/jsx-runtime"/g, `from ${JSON.stringify(pathToFileURL(req.resolve('react/jsx-runtime')).href)}`)
    .replace(/from "react"/g, `from ${JSON.stringify(pathToFileURL(req.resolve('react')).href)}`)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-editor-web-'))
  const file = path.join(dir, 'Editor.mjs')
  fs.writeFileSync(file, js)
  try { return await import(pathToFileURL(file).href) }
  finally { fs.rmSync(dir, {recursive: true, force: true}) }
}

const E = await load()

test('folder tree: dirs first, nested, collapsible and reveal ancestors', () => {
  const root = E.buildTree(['b.txt', 'src/web/Editor.tsx', 'src/a.ts', 'README.md', 'src/web/Editor.css'])
  const collapsed = E.visibleRows(root, new Set())
  assert.deepEqual(collapsed.rows.map(r => r.node.path), ['src', 'b.txt', 'README.md'])
  const open = E.visibleRows(root, new Set(['src', 'src/web']))
  assert.deepEqual(open.rows.map(r => [r.node.path, r.depth]), [
    ['src', 0], ['src/web', 1], ['src/web/Editor.css', 2], ['src/web/Editor.tsx', 2], ['src/a.ts', 1], ['b.txt', 0], ['README.md', 0],
  ])
  assert.deepEqual(E.visibleRows(root, new Set(), true).rows.length, 7)
  assert.deepEqual(E.ancestors('src/web/Editor.tsx'), ['src', 'src/web'])
  const capped = E.visibleRows(root, new Set(), true, 3)
  assert.equal(capped.rows.length, 3)
  assert.equal(capped.truncated, true)
})

test('in-file search is literal, case aware and bounded', () => {
  assert.deepEqual(E.findMatches('Foo foo FOO', 'foo'), [0, 4, 8])
  assert.deepEqual(E.findMatches('Foo foo FOO', 'foo', true), [4])
  assert.deepEqual(E.findMatches('a.b axb', '.'), [1]) // 정규식으로 해석하지 않음
  assert.deepEqual(E.findMatches('(((', '(('), [0])
  assert.deepEqual(E.findMatches('abc', ''), [])
  assert.equal(E.findMatches('x'.repeat(50), 'x', false, 10).length, 10)
  // 소문자화로 길이가 바뀌는 문자(İ)는 위치 보존을 위해 구분 검색으로 처리
  assert.deepEqual(E.findMatches('İa ia', 'ia'), [3])
})

test('syntax tokens keep the exact text and never emit markup', () => {
  const js = E.langOf('src/x.tsx')
  assert.ok(js)
  const line = `const s = '<img src=x onerror=alert(1)>' // 주석 <b>`
  const {toks} = E.tokenizeLine(line, js)
  assert.equal(toks.map(t => t.v).join(''), line)
  assert.deepEqual(toks.filter(t => t.k !== 'txt').map(t => t.k), ['kw', 'str', 'com'])
  const multi = E.highlight('a /* x\ny */ 1\n"q"', js)
  assert.deepEqual(multi.map(l => l.map(t => t.k)), [['txt', 'com'], ['com', 'txt', 'num'], ['str']])
  const py = E.langOf('tool.py')
  assert.deepEqual(E.tokenizeLine('x = "#" # c', py).toks.map(t => t.k), ['txt', 'str', 'txt', 'com'])
  assert.equal(E.langOf('LICENSE'), null)
  assert.equal(E.highlight('x', null), null)
  assert.equal(E.highlight('a\n'.repeat(E.HL_MAX_LINES + 1), js), null)
  const long = 'x'.repeat(E.HL_MAX_LINE + 1)
  assert.deepEqual(E.highlight(long, js), [[{k: 'txt', v: long}]])
  const unterminated = E.tokenizeLine('"abc\\', js)
  assert.equal(unterminated.toks.map(t => t.v).join(''), '"abc\\')
})

test('HEAD diff keeps its size guard', () => {
  assert.deepEqual(E.lineDiff('a\nb', 'a\nc').map(d => d.kind + d.text), [' a', '-b', '+c'])
  assert.equal(E.lineDiff('a\n'.repeat(6000), 'b\n'.repeat(6000)), null)
})
