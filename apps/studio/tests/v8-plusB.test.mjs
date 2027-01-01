import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {grant8,take8,allowed8} from '../src/continue8.ts'
test('accepted job only; scope expiry and single use',()=>{
 const db=new DatabaseSync(':memory:')
 db.exec("CREATE TABLE jobs(id TEXT,slug TEXT,status TEXT); INSERT INTO jobs VALUES('x','a','done')")
 const scope={slug:'a',revision:'r',until:Date.now()+10000}
 const approve=decision=>grant8(db,'x',scope,[{id:'summary',status:'succeeded',output:JSON.stringify({decision,reason:'test'})}])
 assert.equal(approve('ASK'),undefined)
 const key=approve('ACCEPT')
 assert.ok(key)
 assert.throws(()=>take8(db,key,'b','r'))
 assert.throws(()=>take8(db,key,'a','wrong'))
 assert.throws(()=>take8(db,key,'a','r',scope.until))
 assert.equal(take8(db,key,'a','r'),scope.until)
 assert.throws(()=>take8(db,key,'a','r'))
 assert.equal(approve('ACCEPT'),undefined)
 db.close()
})
test('role restrictions cannot add hosts or execution rights',()=>{
 const p=JSON.stringify([{stage:'test',host:'codex',tools:['next']}])
 assert.ok(allowed8(p,'test','codex','next'))
 assert.equal(allowed8(p,'test','codex','run'),false)
 assert.equal(allowed8(p,'test','claude','next'),false)
 assert.equal(allowed8('invalid','test','codex','next'),false)
})
