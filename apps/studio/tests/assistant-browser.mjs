import {studio} from '../src/server.ts'
import {chromium} from 'playwright'
import {once} from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
const root=fs.mkdtempSync(path.join(os.tmpdir(),'acx-beta-'))
const dir=path.join(root,'.sdlc','sample')
fs.mkdirSync(dir,{recursive:true})
fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({stage:'design',revision:1,request:'Test',history:[]}))
process.env.ACX_ASSISTANT='1'
process.env.ACX_LOCAL_PROJECTS=JSON.stringify([root])
const {server,ticket}=studio(root,false,true,path.join(root,'store'),undefined,true,true)
let browser
try{
 browser=await chromium.launch({channel:'chrome',headless:true})
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 const page=await browser.newPage()
 page.setDefaultTimeout(9000)
 const errors=[],posts=[]
 page.on('pageerror',e=>errors.push(e.message))
 page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/v1/assistant/'))posts.push(r.url())})
 await page.goto('http://127.0.0.1:'+server.address().port+'/#'+ticket)
 await page.locator('.acx-trigger').click()
 await page.getByText('판단 기준 기억 · 이 작업만').click()
 await page.getByLabel('확정한 판단').fill('synthetic')
 await page.getByLabel('근거와 적용 조건').fill('case 1')
 await page.getByText('확인 후 저장',{exact:true}).click()
 await page.getByText('목표 검토에 복사').waitFor()
 await page.getByLabel('업무 목표').fill('고객 데이터 골라서 써')
 await page.getByText(/어떤 작업과 어떤 기준/).waitFor()
 await page.getByLabel('업무 목표').fill('현재 테스트 결과를 정리해줘')
 await page.getByText('목표 분석 · 전송 전 검토').waitFor()
 await page.getByText('검증 계획과 복구 조건').click()
 await page.getByText('기존 통과 사례의 회귀 확인',{exact:true}).waitFor()
 await page.getByLabel('업무 목표').fill('현재 테스트 실패 기록은 로컬에서만 확인해줘')
 assert.equal(await page.getByText('목표 분석 · 전송 전 검토').count(),0)
 await page.getByText('입력 지우기',{exact:true}).click()
 await page.getByText('등록 프로젝트 현황').click()
 await page.getByText('요약 조회',{exact:true}).click()
 await page.getByText(/진행 1 \/ 1/).waitFor()
 await page.getByText('비서 선호와 호스트 진단').click()
 await page.getByText('다음에도 이렇게',{exact:true}).click()
 await page.reload()
 await page.getByLabel('업무 목표').waitFor()
 await page.getByText('판단 기준 기억 · 이 작업만').click()
 await page.getByText('목표 검토에 복사').click()
 assert.match(await page.getByLabel('기준 자료와 사람이 정한 조건').inputValue(),/synthetic/)
 await page.getByText('판단 기록 삭제').click()
 await page.getByText('삭제했습니다.',{exact:true}).waitFor()
 await page.getByText('입력 지우기',{exact:true}).click()
 await page.getByText('에이전트 작업 계획',{exact:true}).click()
 await page.getByLabel('검토 요청',{exact:true}).fill('test review')
 await page.getByText('전송 없이 모의 실행',{exact:true}).click()
 await page.getByText(/모의 실행 통과/).waitFor()
 assert.deepEqual(posts,[])
 assert.deepEqual(errors,[])
 console.log('PASS assistant triage, portfolio, preference reload, zero assistant POST requests')
}finally{await browser?.close();server.closeAllConnections();server.close();await once(server,'close');fs.rmSync(root,{recursive:true,force:true,maxRetries:5})}
