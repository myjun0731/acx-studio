import {studio} from '../src/server.ts'
import {chromium} from 'playwright'
import {once} from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
if(process.env.GITHUB_ACTIONS!=='true'||process.platform!=='win32')throw Error('Windows CI only')
process.env.ACX_ASSISTANT='1'
const servers=[]
const browser=await chromium.launch({channel:'chrome',headless:true})
let rootSaved;async function machine(){
 const root=rootSaved??=fs.mkdtempSync(path.join(process.env.RUNNER_TEMP,'plus-synthetic-'))
 const dir=path.join(root,'.sdlc','sample')
 fs.mkdirSync(dir,{recursive:true})
 fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({stage:'design',revision:1,request:'Test',history:[]}))
 process.env.ACX_LOCAL_PROJECTS=JSON.stringify([root])
 const {server,ticket}=studio(root,false,true,path.join(root,'store'),undefined,true,true)
 servers.push(server)
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 const page=await browser.newPage()
 page.setDefaultTimeout(20000)
 page.on('response',r=>{if(r.url().endsWith('/vault'))console.log('vault status',r.status())})
 await page.goto('http://127.0.0.1:'+server.address().port+'/#'+ticket)
 await page.locator('.acx-trigger').click()
 await page.getByText('판단 기준 기억 · 이 작업만').click()
 await page.getByPlaceholder('연결 이름').fill('test-group')
 // Saving or training clears the passphrase. Fill only immediately before use.
 return page
}
try{
 const a=await machine()
 await a.getByLabel('확정한 판단').fill('sample A')
 await a.getByLabel('근거와 적용 조건').fill('fixture')
 await a.getByText('확인 후 저장',{exact:true}).click()
 await a.getByPlaceholder('민감하지 않은 표현').fill('와장창')
 await a.getByText('예시 확인 및 재학습').click()
 await a.getByText('예시 삭제').waitFor()
 await a.getByPlaceholder('암호 16자 이상').fill('synthetic-only-for-tests')
 const dl=a.waitForEvent('download')
 await a.getByText('암호화 파일 저장').click()
 const file=await (await dl).path()
 await a.getByPlaceholder('암호 16자 이상').fill('synthetic-only-for-tests')
 a.once('dialog',d=>d.accept())
 await a.getByLabel('복구 파일 확인 후 PC 저장').setInputFiles(file)
 await a.getByText(/PC에 저장했습니다/).waitFor()
 await a.close()
 const b=await machine()
 assert.equal(await b.getByLabel('확정한 판단').inputValue(),'')
 await b.getByPlaceholder('암호 16자 이상').fill('synthetic-only-for-tests')
 b.once('dialog',d=>d.accept())
 await b.getByText('암호로 PC 사본 열기').click()
 await b.getByText('예시 삭제').waitFor()
 await b.getByLabel('업무 목표').fill('와장창')
 await b.getByText(/내 예시 기반 추천/).waitFor()
 assert.equal(await b.getByLabel('확정한 판단').inputValue(),'sample A')
 console.log('PASS same workspace, two ports and isolated Chrome contexts, DPAPI restore')}finally{await browser.close();for(const s of servers){s.closeAllConnections();s.close()}}
