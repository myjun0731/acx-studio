import test from 'node:test'
import assert from 'node:assert/strict'
import {invokeRunner,decode} from '../src/runner.ts'
test('exit status and wire format remain separate',()=>{
 assert.equal(decode(0,'{"ok":true}','run').ok,true)
 assert.equal(decode(0,'{"schema":"acx.sdlc.recovery/1"}','recovery').schema,'acx.sdlc.recovery/1')
 assert.equal(decode(3,'','run').waiting,'session')
 assert.equal(decode(3,'{"ok":true,"next":{"call":"approve"}}','resume').waiting,'user')
 for(const [status,kind] of [[0,'invalid'],[1,'failed'],[2,'refused'],[null,'failed']])
  assert.throws(()=>decode(status,'private payload','run'),e=>e.kind===kind&&!e.message.includes('private'))
 assert.throws(()=>decode(0,'{}','next'))
 assert.equal(decode(3,'{"next":{"call":"session"}}','next').next.call,'session')
 assert.equal(decode(3,'{"waiting":"user"}','verify').waiting,'user')
})
test('timeout does not return success or run again',async()=>{
 await assert.rejects(invokeRunner(process.cwd(),['help'],1),e=>e.kind==='timeout'&&e.pid>0)
})
