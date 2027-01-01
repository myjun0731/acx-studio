import assert from 'node:assert/strict'
import test from 'node:test'
import {brief,canPlan,interpretation} from '../src/assistant.ts'
test('clarification prompts exclude implicit context and do not unlock the plan',()=>{
 const text='그거 좀 보기 좋게 해줘'
 const prompt=interpretation(text,'private-project')
 assert.ok(prompt.includes(text)&&!prompt.includes('private-project'))
 assert.equal(canPlan(text,'','private-project'),false)
 for(const g of ['고객 자료','토큰 보기','private data','로컬에서만','그거 어제 거','비밀','자료 선택','외부 전송','오늘 보고서','send files'])assert.equal(interpretation(g,'demo'),'')
})
test('same request produces evidence-sensitive local next steps',()=>{
 const g='지금 막힌 항목 좀 모아 줘'
 const inspect=(stage,n)=>brief(g,'task','1',stage,n)
 assert.equal(inspect('analysis',0).mode,'act')
 assert.match(inspect('design',0).hint,/승인/)
 assert.match(inspect('test',3).hint,/3건/)
 assert.match(inspect('test',0).hint,/알려주세요/)
})
