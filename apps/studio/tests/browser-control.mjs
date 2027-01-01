import {chromium} from 'playwright'
import {studio} from '../src/server.ts'
import {once} from 'node:events'
import {execFileSync} from 'node:child_process'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const base=fs.mkdtempSync(path.join(os.tmpdir(),'studio-console-'))
const root=path.join(base,'repo')
fs.mkdirSync(root)
const exec=(exe,args)=>execFileSync(exe,args,{cwd:root,encoding:'utf8'})
exec('git',['init','-q'])
exec('git',['-c','user.name=Test','-c','user.email=test@example.org','commit','--allow-empty','-qm','init'])
exec(process.execPath,[path.resolve(import.meta.dirname,'../../../plugins/sdlc/runner/acx.cjs'),'state','init','pilot','--request','local fixture'])
const dir=path.join(root,'.sdlc','pilot')
fs.writeFileSync(path.join(dir,'01-analysis.md'),'## 8. Preservation conditions\n- KEEP-1: keep all tests\n')
const {server,ticket}=studio(root,false,true,path.join(base,'db'))
server.listen(0,'127.0.0.1')
await once(server,'listening')
let browser
try{
 browser=await chromium.launch({channel:'chrome',headless:true})
 const page=await browser.newPage()
 page.setDefaultTimeout(8000)
 const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 page.on('dialog',d=>d.accept())
 await page.goto('http://127.0.0.1:'+server.address().port+'/#'+ticket)
 await page.locator('.run-header').waitFor().catch(async error=>{
  console.error(errors, (await page.locator('body').innerText()).slice(0,250))
  throw error
 })
 await page.locator('#tab-tools').click()
 const btn=name=>page.getByRole('button',{name,exact:true})
 await page.getByRole('tab',{name:'실행 제어',exact:true}).click()
 const original=fs.readFileSync(path.join(dir,'state.json'),'utf8')
 await btn('초안 미리보기').click()
 const preview=page.locator('.execution-summary output')
 await preview.waitFor()
 const fingerprint=(await preview.innerText()).match(/[0-9a-f]{12}/)[0]
 assert.equal(fs.readFileSync(path.join(dir,'state.json'),'utf8'),original)
 await btn('흐름 연결').click()
 await page.getByText(/흐름 연결 완료/).waitFor()
 await page.getByText(new RegExp('계획 L[0-4] · '+fingerprint)).waitFor()
 assert.ok(await btn('승인').isDisabled())
 await page.getByRole('checkbox',{name:/문서를 모두 검토/}).check()
 await btn('승인').click()
 await page.getByText(/승인 완료/).waitFor()
 assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'state.json'))).stage,'design')
 await btn('일시정지').click()
 await page.getByText(/일시정지 완료/).waitFor()
 assert.ok(await btn('한 단계 실행').isDisabled())
 await btn('재개').click()
 await page.getByText(/재개 완료/).waitFor()
 await btn('한 단계 실행').click()
 await page.getByText(/한 단계 실행 완료/).waitFor()
 assert.ok(fs.existsSync(path.join(dir,'run/handoff/design.md')))
 await page.getByRole('tab',{name:'근거 비교',exact:true}).click()
 await page.getByText(/버전 [0-9]+개/).waitFor()
 await page.getByText('새 작업 만들기').click()
 await page.locator('[name=slug]').fill('second-task')
 await page.locator('[name=request]').fill('new acceptance test')
 await btn('분석 단계로 등록').click()
 await page.locator('.run-item').filter({hasText:'second-task'}).waitFor()
 assert.deepEqual(errors,[])
 console.log('PASS: browser bind, approval, pause, resume, real handoff and version comparison')
}finally{
 await browser?.close()
 server.closeAllConnections();await new Promise(done=>server.close(done))
 fs.rmSync(base,{recursive:true,force:true,maxRetries:5})
}
