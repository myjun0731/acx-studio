import {chromium} from 'playwright'
import {launch} from '../launch.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'studio-launch-'))
const base=path.join(tmp,'settings')
const root=path.join(tmp,'test repo')
const cwd=path.join(root,'nested')
fs.mkdirSync(cwd,{recursive:true})
const git=(...args)=>execFileSync('git',args,{cwd:root})
git('init','-q')
git('-c','user.name=Test','-c','user.email=test@example.org','commit','--allow-empty','-qm','init')
const browser=await chromium.launch({channel:'chrome',headless:true})
let page
async function open(url){
 page=await browser.newPage()
 page.setDefaultTimeout(8000)
 await page.goto(url)
 await page.getByText('프로젝트 현황',{exact:false}).first().waitFor()
 assert.equal(page.url().includes(url.split('#')[1]),false)
}
const run=(...args)=>launch(args,{base,cwd,open})
try {
 const first=await run('open')
 assert.equal(first.root,fs.realpathSync(root))
 assert.equal(first.control,false)
 assert.equal(first.browserConnected,true)
 assert(!fs.existsSync(path.join(root,'.sdlc')))
 await page.getByText('읽기 전용',{exact:true}).first().waitFor()
 const task=await run('open','--recent','1','--task','login-limit','--request','로그인 제한','--host','claude')
 assert.equal(task.run.stage,'analysis')
 await page.locator('.run-header h1').filter({hasText:'login-limit'}).waitFor()
 assert.equal((await run('list')).length,1)
 assert.equal((await run('running')).length,2)
 await assert.rejects(run('open','--task','login-limit','--request','other','--host','codex'))
 await run('forget','1')
 assert.deepEqual(await run('list'),[])
 await assert.rejects(run('open','--recent','1'))
 await run('open','--project',root,'--control')
 page.on('dialog',d=>d.accept())
 await page.getByText('새 작업 만들기').click()
 await page.locator('input[name=slug]').fill('second')
 await page.locator('input[name=request]').fill('추가 작업')
 await page.getByText('분석 단계로 등록').click()
 await page.getByText('second',{exact:true}).first().waitFor()
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'.sdlc/second/state.json'))).stage,'analysis')
 await run('clear')
 assert.deepEqual(await run('list'),[])
 console.log('PASS auto-discovery, read-only, recent, task, collision, browser creation')
} finally {
 const instances=await run('running')
 for(const x of instances)await run('stop',x.id)
 await browser.close()
 await wait(1600)
 for(const x of instances)await assert.rejects(fetch('http://127.0.0.1:'+x.port+'/'))
 fs.rmSync(tmp,{recursive:true,force:true})
}
