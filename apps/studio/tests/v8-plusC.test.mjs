import test from 'node:test'
import assert from 'node:assert/strict'
import {archive8,learn8} from '../src/idle8.ts'
import {watcher} from '../src/watch7.mjs'
import {DatabaseSync} from 'node:sqlite'
test('idle reports are fenced and omit raw content; relapse blocks recommendation',()=>{
 const now=Date.now()
 const rows=[{slug:'demo',problems:[],request:'SECRET',stage:'test',updatedAt:new Date(now-3600000).toISOString(),events:['error','ok','error','ok'].map((outcome,i)=>({at:new Date(now-3600000+i).toISOString(),outcome,kind:'step',stage:'test'}))}]
 assert.equal(learn8(rows[0],now)[0].candidate,true)
 rows[0].events.push({...rows[0].events[0],at:new Date(now-3500000).toISOString()})
 assert.equal(learn8(rows[0],now)[0].candidate,false)
 const db=new DatabaseSync(':memory:'),w=watcher(db)
 w.claim('a',now)
 assert.equal(archive8(db,'b',rows,now),false)
 assert.ok(archive8(db,'a',rows,now))
 assert.equal(archive8(db,'a',rows,now),false)
 assert.doesNotMatch(db.prepare('SELECT body FROM idle8').get().body,/SECRET/)
 w.stop()
 assert.equal(archive8(db,'a',rows,now),false)
 db.close()
})
