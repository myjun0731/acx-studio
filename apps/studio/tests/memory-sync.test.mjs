import assert from 'node:assert/strict'
import test from 'node:test'
import {openCard,seal,train} from '../src/memory.ts'
const pass='synthetic-test-key-long'
const card={decision:'확인',source:'test',revision:'1',until:new Date(Date.now()+60000).toISOString(),examples:[{text:'지금 어디쯤',label:'진행 확인'}]}
test('encrypted manual sync checks task, secret, revision, integrity and expiry',async()=>{
 const b=await seal(card,pass,'a')
 assert.deepEqual(await openCard(b,pass,'a','1'),card)
 for(const args of [[b,pass,'b','1'],[b,pass,'a','2'],[b,pass+'!', 'a','1'],[b.slice(0,-1),pass,'a','1'],[await seal({...card,until:'invalid'},pass,'a'),pass,'a','1']])await assert.rejects(openCard(...args))
})
test('retraining removes deleted examples and abstains on conflicting labels',()=>{
 assert.equal(train(card.examples)('어디쯤'),'진행 확인')
 assert.equal(train([])('어디쯤'),'')
 assert.equal(train([...card.examples,{text:'지금 어디쯤',label:'변경 검토'}])('어디쯤'),'')
})
