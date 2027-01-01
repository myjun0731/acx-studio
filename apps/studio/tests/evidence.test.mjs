import {evidence} from '../src/evidence.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
const state={baseRef:'a',stage:'done',history:[{step:'test',gate:'pass'},{review:'cross'}]}
const ac={id:'AC-001-1',tests:['a'],status:'met',results:[{tc:'a',head:'pass',base:'fail',kind:'new'}]}
const trace={gate:{status:'pass',problems:[],baseRef:'a'},requirements:[{acceptance:[ac]}]}
const r={host:'Claude Code',peer:'Codex',session:0,status:'ledger-confirmed',verdict:'pass'}
test('review evidence cannot hide stale results or missing links',()=>{
 assert.deepEqual(evidence(state,trace,[r]).issues,[])
 for(const status of ['stale','single','issues','disagree','partial','unverified'])assert.ok(evidence(state,trace,[r,{...r,status}]).issues.length)
 for(const bad of [null,{...trace,requirements:[]},{...trace,requirements:[{acceptance:[ac,ac]}]},{...trace,gate:{...trace.gate,baseRef:'b'}}])assert.ok(evidence(state,bad,[r]).issues.length)
 for(const change of [{results:[]},{tests:[]},{status:'manual'},{status:'unknown'}])assert.ok(evidence(state,{...trace,requirements:[{acceptance:[{...ac,...change}]}]},[r]).issues.length)
 assert.ok(evidence({...state,stage:'test'},trace,[r]).issues.length)
})
