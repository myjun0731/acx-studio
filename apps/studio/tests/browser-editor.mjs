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
fs.mkdirSync(path.join(root,'src'))
const file=path.join(root,'src','first.ts')
fs.writeFileSync(file,'const sample = 1')
fs.writeFileSync(path.join(root,'second.ts'),'const other = 2')
exec('git',['add','.'])
exec('git',['-c','user.name=Test','-c','user.email=test@example.org','commit','-qm','init'])
const {server,ticket}=studio(root,false,true,path.join(base,'db'),undefined,true)
server.listen(0,'127.0.0.1')
await once(server,'listening')
let browser
try {
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage()
  page.setDefaultTimeout(6000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto('http://127.0.0.1:'+server.address().port+'/#'+ticket)
  const ed=page.locator('.ed')
  const tree=ed.locator('.ed-side')
  const folder=tree.getByText('src',{exact:true}).first()
  const first=tree.getByText('first.ts',{exact:true})
  await folder.waitFor()
  if(await first.isVisible())await folder.click()
  assert.equal(await first.isVisible(),false)
  await folder.click()
  await first.click()
  const area=ed.locator('textarea:visible')
  const draft='const sample = 123 // <img src=x>'
  await area.fill(draft)
  await tree.getByText('second.ts',{exact:true}).click()
  await page.waitForFunction(()=>document.querySelector('.ed textarea')?.value.includes('other'))
  await ed.locator('.ed-main').getByText('first.ts',{exact:true}).first().click()
  assert.equal(await area.inputValue(),draft)
  await ed.locator('.ed-hl span').first().waitFor({state:'attached'})
  await area.press('Control+f')
  await ed.locator('.ed-search-input').fill('sample')
  await ed.locator('.ed-search-count').getByText('1 / 1').waitFor()
  assert.equal(await ed.locator('img').count(),0)
  assert.equal(fs.readFileSync(file,'utf8'),'const sample = 1')
  await ed.locator('.ed-search-input').press('Escape')
  await area.press('Control+s')
  await ed.getByText(/저장했습니다/).waitFor()
  assert.equal(fs.readFileSync(file,'utf8'),draft)
  for(const width of [390,768,1440]){
    await page.setViewportSize({width,height:800})
    assert.ok(await ed.evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1),String(width))
  }
  assert.deepEqual(errors,[])
  console.log('Editor browser checks passed')
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
  await once(server,'close')
  fs.rmSync(base,{recursive:true,force:true,maxRetries:4})
}
