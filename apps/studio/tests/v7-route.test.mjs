import test from 'node:test'
import assert from 'node:assert/strict'
import {verdict,policy,upgrade,proposal} from '../src/agentPolicy.ts'
test('new plans are opaque to legacy consumers and reject malformed verdicts',()=>{
 const doc=upgrade(proposal('check','lead',true,true,true,4,true,true))
 assert.equal(doc.tasks,undefined)
 assert.equal(policy(doc).format,2)
 assert.throws(()=>policy({...doc,tasks:[]}))
 for(const x of ['REVISE(보완)','{}','{"decision":"REVISE","reason":""}','{"decision":"REVISE","reason":"a","decision":"REVISE"}'])assert.equal(verdict(x),'ASK')
 for(const decision of ['ACCEPT','REVISE','ASK'])assert.equal(verdict(JSON.stringify({decision,reason:'ok'})),decision)
})
