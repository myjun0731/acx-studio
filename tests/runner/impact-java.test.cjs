'use strict'
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { impact, inventory } = require(path.resolve(__dirname, '../../plugins/sdlc/runner/lib/impact.cjs'))

const J = 'src/main/java/com/acme'
const T = 'src/test/java/com/acme'
const R = 'src/main/resources/mapper'
const W = 'src/main/webapp/WEB-INF/views'
const MAPPER = (where, extra = '') => `<?xml version="1.0" encoding="UTF-8"?>
<mapper namespace="com.acme.UserMapper">
  <sql id="cols">id, name</sql>
  <select id="selectUser" resultType="map">
    SELECT <include refid="cols"/> FROM users WHERE ${where}
  </select>
  <select id="selectAll" resultType="map">
    SELECT <include refid="cols"/> FROM users
  </select>
  <update id="touch">UPDATE users SET name = name</update>${extra}
</mapper>
`
const BASE = {
  [`${J}/UserMapper.java`]: 'package com.acme;\n\npublic interface UserMapper {\n  Map<String, Object> selectUser(String id);\n  List<Map<String, Object>> selectAll();\n}\n',
  [`${J}/UserService.java`]: 'package com.acme;\n\npublic class UserService {\n  private UserMapper userMapper;\n\n  public Map<String, Object> find(String id) {\n    return userMapper.selectUser(id);\n  }\n}\n',
  [`${J}/UserController.java`]: 'package com.acme;\n\npublic class UserController {\n  private UserService userService;\n\n  @GetMapping("/user")\n  public String view(String id) {\n    userService.find(id);\n    return "user/view";\n  }\n}\n',
  [`${J}/AuditDao.java`]: 'package com.acme;\n\npublic class AuditDao {\n  public int stamp(SqlSession s) {\n    return s.update("UserMapper.touch");\n  }\n}\n',
  [`${J}/Unrelated.java`]: 'package com.acme;\n\npublic class Unrelated {\n  public Object run(Repo r) {\n    return r.selectUser("x");\n  }\n}\n',
  [`${T}/UserServiceTest.java`]: 'package com.acme;\n\nclass UserServiceTest {\n  void finds() { new UserService().find("1"); }\n}\n',
  [`${T}/AuditDaoTest.java`]: 'package com.acme;\n\nclass AuditDaoTest {\n  void stamps() { new AuditDao().stamp(null); }\n}\n',
  [`${R}/UserMapper.xml`]: MAPPER('id = #{id}'),
  [`${W}/user/view.jsp`]: '<%@ page contentType="text/html" %>\n<%@ include file="/WEB-INF/views/inc/header.jspf" %>\n<script>\nfunction load() { return fetch("/user") }\n</script>\n<% service.find("1"); %>\n',
  [`${W}/inc/header.jspf`]: '<div class="header">Header</div>\n',
  'pom.xml': '<project><modelVersion>4.0.0</modelVersion></project>\n',
  'web/app.css': 'body { color: black }\n',
  'web/app.js': 'function greet(n) {\n  return "hi " + n\n}\nfunction main() { return greet("x") }\n',
}

function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acx-impact-java-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8' }).trim()
  const write = (name, body) => {
    const f = path.join(root, name)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, body)
  }
  git('init', '-q')
  for (const [name, body] of Object.entries(BASE)) write(name, body)
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=t@example.org', 'commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  return { root, base, write, run: () => impact(root, base) }
}
const find = (r, symbol) => r.symbols.find(s => s.symbol === symbol)
const files = item => [...new Set(item.callers.map(c => c.file))].sort()

test('mapper statement change reaches the interface caller, its callers and Java tests', t => {
  const { write, run } = setup(t)
  write(`${R}/UserMapper.xml`, MAPPER('id = #{id} AND deleted = 0'))
  const r = run()
  const item = find(r, 'com.acme.UserMapper.selectUser')
  assert.equal(item.kind, 'mapper')
  assert.equal(r.status, 'candidates')
  assert.ok(files(item).includes(`${J}/UserService.java`))
  assert.ok(files(item).includes(`${J}/UserController.java`), 'transitive caller via UserService.find')
  assert.ok(!files(item).includes(`${J}/Unrelated.java`), 'same method name without the mapper type is not a caller')
  assert.ok(!files(item).includes(`${J}/UserMapper.java`))
  assert.deepEqual(item.tests, [`${T}/UserServiceTest.java`])
  assert.ok(!find(r, 'com.acme.UserMapper.selectAll'), 'untouched statements are not seeded')
})

test('a string statement id in a DAO is followed', t => {
  const { write, run } = setup(t)
  write(`${R}/UserMapper.xml`, MAPPER('id = #{id}').replace('SET name = name', 'SET name = TRIM(name)'))
  const item = find(run(), 'com.acme.UserMapper.touch')
  const dao = item.callers.find(c => c.file === `${J}/AuditDao.java`)
  assert.equal(dao.caller, 'stamp')
  assert.deepEqual(item.tests, [`${T}/AuditDaoTest.java`])
})

test('a changed sql fragment reaches every statement that includes it', t => {
  const { write, run } = setup(t)
  write(`${R}/UserMapper.xml`, MAPPER('id = #{id}').replace('id, name', 'id, name, email'))
  const item = find(run(), 'com.acme.UserMapper.cols')
  const via = item.callers.filter(c => c.file === `${R}/UserMapper.xml`).map(c => c.caller).sort()
  assert.deepEqual(via, ['com.acme.UserMapper.selectAll', 'com.acme.UserMapper.selectUser'])
  assert.ok(files(item).includes(`${J}/UserService.java`))
})

test('a deleted mapper statement is still seeded', t => {
  const { write, run } = setup(t)
  write(`${R}/UserMapper.xml`, MAPPER('id = #{id}').replace(/\n {2}<update id="touch">.*<\/update>/, ''))
  const item = find(run(), 'com.acme.UserMapper.touch')
  assert.ok(item.callers.some(c => c.file === `${J}/AuditDao.java`))
})

test('a mapper change outside any statement is reported as unresolved, not as no impact', t => {
  const { write, run } = setup(t)
  write(`${R}/UserMapper.xml`, MAPPER('id = #{id}', '\n  <cache/>'))
  const r = run()
  assert.deepEqual(r.unresolved, [`${R}/UserMapper.xml`])
  assert.equal(r.complete, false)
  assert.equal(r.status, 'incomplete')
})

test('a changed Java method reaches Java callers, JSP scriptlets and tests', t => {
  const { write, run } = setup(t)
  write(`${J}/UserService.java`, BASE[`${J}/UserService.java`].replace('return userMapper', 'if (id == null) return null;\n    return userMapper'))
  const item = find(run(), 'find')
  assert.equal(item.kind, 'java')
  assert.ok(files(item).includes(`${J}/UserController.java`))
  assert.ok(files(item).includes(`${W}/user/view.jsp`))
  assert.deepEqual(item.tests, [`${T}/UserServiceTest.java`])
})

test('a changed JSPF fragment lists the pages that include it', t => {
  const { write, run } = setup(t)
  write(`${W}/inc/header.jspf`, '<div class="header">New header</div>\n')
  const r = run()
  const item = find(r, `${W}/inc/header.jspf`)
  assert.equal(item.kind, 'page')
  assert.deepEqual(files(item), [`${W}/user/view.jsp`])
  assert.equal(r.status, 'candidates')
})

test('unsupported and withheld changes are not reported as no impact', t => {
  const { write, run } = setup(t)
  write('web/app.css', 'body { color: red }\n')
  write('pom.xml', '<project><modelVersion>4.0.1</modelVersion></project>\n')
  write('config/secrets.yml', 'value: x\n')
  const r = run()
  assert.deepEqual(r.symbols, [])
  assert.deepEqual(r.unsupported.sort(), ['pom.xml', 'web/app.css'])
  assert.equal(r.withheld, 1)
  assert.ok(!JSON.stringify(r).includes('secrets.yml'), 'sensitive paths are counted, never named')
  assert.equal(r.status, 'incomplete')
})

test('no changes and analysed changes without candidates are told apart', t => {
  const { write, run } = setup(t)
  assert.equal(run().status, 'unchanged')
  write('web/app.js', `// note\n${BASE['web/app.js']}`)
  const r = run()
  assert.equal(r.status, 'none')
  assert.equal(r.complete, true)
  assert.deepEqual(r.analyzed, ['web/app.js'])
})

test('JS impact keeps its shape and ignores Java methods of the same name', t => {
  const { write, run } = setup(t)
  write('web/app.js', BASE['web/app.js'].replace('"hi "', '"hello "'))
  write(`${J}/Greeter.java`, 'package com.acme;\n\npublic class Greeter {\n  void hi() { greet("x"); }\n}\n')
  const item = find(run(), 'greet')
  assert.equal(item.kind, undefined)
  assert.deepEqual(item.callers.map(c => Object.keys(c)), [['file', 'line', 'caller', 'test', 'calls']])
  assert.deepEqual(item.callers.map(c => c.file), ['web/app.js'])
})

test('the default inventory stays JS/TS/Python only; extended inventory is opt-in', t => {
  const { root, base, write } = setup(t)
  write(`${J}/UserService.java`, `${BASE[`${J}/UserService.java`]}// x\n`)
  const plain = inventory(root, base)
  assert.ok([...plain.files.keys()].every(f => /\.(js|json)$/.test(f)), [...plain.files.keys()].join())
  assert.ok(!plain.lines.has(`${J}/UserService.java`))
  assert.deepEqual(plain.unsupported, [`${J}/UserService.java`])
  const wide = inventory(root, base, { extended: true })
  assert.ok(wide.files.has(`${R}/UserMapper.xml`))
  assert.ok(!wide.files.has('pom.xml'), 'non-mapper XML is not kept')
  assert.ok(wide.lines.has(`${J}/UserService.java`))
  assert.throws(() => inventory(root, base, 'extended'), /options must be an object/)
  assert.throws(() => inventory(root, 'HEAD'), /base commit hash/)
})

test('oversized changed sources are skipped and make the result incomplete', t => {
  const { write, run } = setup(t)
  write(`${J}/UserService.java`, `${BASE[`${J}/UserService.java`]}// ${'x'.repeat(530000)}\n`)
  const r = run()
  assert.ok(r.skipped.includes(`${J}/UserService.java`))
  assert.ok(!r.analyzed.includes(`${J}/UserService.java`))
  assert.equal(r.complete, false)
})

test('removing only a SQL body line still reaches the owning mapper and caller', t => {
  const { write, run } = setup(t)
  const file = [R, 'UserMapper.xml'].join('/')
  write(file, BASE[file].replace(/^    SELECT .* WHERE .*\n/m, ''))
  const item = find(run(), 'com.acme.UserMapper.selectUser')
  assert.ok(files(item).includes(J + '/UserService.java'))
})
