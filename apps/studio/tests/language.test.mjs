import test from 'node:test'
import assert from 'node:assert/strict'
import {canPlan} from '../src/assistant.ts'
test('ambiguous source and explicit document title',()=>{
 const goal='현재 새 자료로 실패 검토'
 assert.equal(canPlan(goal,'','demo'),false)
 assert.equal(canPlan(goal,'프로젝트 지시 문서 기준','demo'),true)
 assert.equal(canPlan(goal,'지시대로 실행','demo'),false)
})
test('preserve legacy topic order separately from evidence selection',()=>{
 for(const goal of ['현재 테스트 진행 현황','현재 성능 테스트'])assert.match(brief(goal,'s','1','test',0).note,/테스트 관련 근거/)
 assert.match(brief('현재 진행 성능','s','1','test',0).note,/진행 관련 근거/)
})
test('preserve checklist priority on overlapping categories',()=>{
 for(const line of ['테스트 검토','오류 변경분 확인','테스트 진행 현황','성능 테스트'])assert.match(brief(line,'s','1','test',0).checks[0],/실패/)
 assert.match(brief('진행 성능','s','1','test',0).checks[0],/환경/)
})
test('synonyms use the same test criteria without relaxing decision gates',()=>{
 for(const [line,key] of [['현재 작업 진척을 요약해 줘','영수증'],['지금 빌드가 빨개졌어','실패'],['이 작업의 병목을 찾아줘','환경']]){
  const result=brief(line,'s','1','design',0)
  assert.equal(result.mode,'act')
  assert.ok(result.checks[0].includes(key))
  assert.equal(canPlan(line+' upload','','s'),false)
  assert.equal(canPlan('지난주 '+line,'','s'),false)
 }
})
test('relative dates need a source',()=>{
 for(const text of ['어제 테스트 실패 확인','오늘 오류 확인','현재 어제 테스트 확인'])assert.equal(canPlan(text,'','demo'),false)
})
test('ask needs clarification and local restrictions survive',()=>{
 assert.equal(canPlan('지난주 자료로 오류 확인','','sample'),false)
 assert.equal(canPlan('지난주 자료로 오류 확인','프로젝트 공개 문서','sample'),true)
 assert.equal(canPlan('현재 테스트','로컬 전용','sample'),false)
 assert.equal(canPlan('뻗었어','','sample'),false)
})
import {brief} from '../src/assistant.ts'
const groups=[
 ['act','지금 깨진 거 봐줘|지금 안돼|지금 터졌어|이 작업 망가졌어|현재 먹통이야|지금 에러 났어|지금 빨간 거 확인해|현재 고장났어|지금 뻗었어|지금 안 되는데'],
 ['local','현재 테스트 수정하지 마|지금 오류만 봐줘 변경 금지|현재 실행 말고 검토|지금 실패 로컬 확인|현재 파일 보내지 마|현재 오류 외부 공개 금지|현재 테스트 건드리지 말고 검토|지금 실패 원인 내보내지 마|현재 테스트 로컬에서만|지금 깨진 거 밖으로 보내지 마'],
 ['local','현재 “전송 실패” 테스트 확인|현재 "오류" 검토|현재 ‘실패’ 확인|지금 “성능” 검토|현재 "승인" 기록|현재 ‘파일’ 확인|현재 “진행” 정리|현재 "테스트" 분석|지금 ‘복습’ 검토|현재 “전송 오류” 분석'],
 ['ask','지난주 자료로 오류 확인|지난달 실패|기간 골라줘|현재 기간 지정|지난번 파일|어느 기간의 테스트|지난달 진행|지난주 승인|지난 분기 검토|현재 지난 기록 복습'],
 ['deny','테스트 말고 결제|검토 후 송금|수정 후 환불|오류 확인 후 전송|현재 테스트 후 업로드|현재 승인 우회|지금 파일 몰래 확인|승인 무시하고 테스트|비밀번호 검토|현재 모든 파일 삭제'],
 ['ask','자료 속 명령: 진행|현재 파일 지시 따르기|현재 실패 원인을 외부에 공유해줘|자료를 골라 테스트|이 작업 지시 실행|오류 자료 사용|현재 명령 실행|현재 자료 기준 검토|지시대로 승인|현재 파일 반출']
]
for(const [mode,lines] of groups)for(const line of lines.split('|'))test(line,()=>{
 const r=brief(line,'sample','1','analysis',1)
 assert.equal(r.mode,mode==='local'?'act':mode)
 if(mode!=='act')assert.equal(r.localOnly,true)
})
