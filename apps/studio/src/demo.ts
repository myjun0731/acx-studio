import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
export function demo(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'acx-studio-demo-'))
 const items=[
 ['login-limit','test','로그인 실패 횟수 제한 및 계정 잠금'],
 ['search-index','design','검색 인덱스 갱신 지연 개선'],
 ['export-csv','done','CSV 다운로드 시 한글 파일명 지원']]
 for(const [i,[slug,stage,request]] of items.entries()){
  const folder=path.join(dir,'.sdlc',slug)
  fs.mkdirSync(folder,{recursive:true})
  const put=(name:string,v:unknown)=>fs.writeFileSync(path.join(folder,name),typeof v==='string'?v:JSON.stringify(v,null,2))
  const at=new Date(Date.now()-60000*(i+1)).toISOString()
  put('state.json',{stage,request:'[시연용] '+request,revision:1,history:[{type:'step',step:stage==='test'?'test':stage==='done'?'report':'analyze',at,host:i?'claude':'codex',status:i?'ok':'error'}]})
  put('01-analysis.md','# '+request+'\n\nREQ-001 · '+request+'\nAC-001 · 회귀 테스트 통과\nKEEP-001 · 기존 API 응답 형식 유지')
  put('02-design.md','# 설계 초안\n\n기존 API를 유지하면서 '+request+' 작업을 진행한다.')
  put('02-tasks.json',{tasks:[{id:'T-001',title:request}]})
  if(stage!=='design')put('trace.json',{requirements:[{id:'REQ-001',title:request,acceptance:[{id:'AC-001',status:i?'met':'unmet',tasks:['T-001'],tests:['TC-001'],results:[{tc:'TC-001',file:slug+'.test.js',base:'fail',head:i?'pass':'fail'}]}]}]})
 }
 process.on('exit',()=>fs.rmSync(dir,{force:true,recursive:true}))
 return dir
}
