import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {exchange} from '../src/vault7.ts'
test('sealed data CAS, task isolation, expiry and deletion',()=>{
 const db=new DatabaseSync(':memory:')
 const op=(action,version=null,task='a')=>exchange(db,task,{action,version,body:'YWFh'.repeat(80),until:Date.now()+60000},x=>x)
 try{
  const {version}=op('save')
  assert.equal(op('read').version,version)
  assert.equal(op('read',null,'b').version,null)
  assert.throws(()=>op('save'))
  op('remove',version)
  assert.equal(op('read').version,null)
  op('save')
  db.exec('UPDATE vault7 SET until=1')
  assert.equal(op('read').version,null)
 }finally{db.close()}
})
test('Windows user protection roundtrip',{skip:process.platform!=='win32'},()=>{
 const db=new DatabaseSync(':memory:')
 try{
  const body='YWFh'.repeat(80)
  exchange(db,'demo',{action:'save',version:null,body,until:Date.now()+60000})
  assert.notEqual(db.prepare('SELECT body FROM vault7').get().body,body)
  assert.equal(exchange(db,'demo',{action:'read'}).body,body)
 }finally{db.close()}
})
