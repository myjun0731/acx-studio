import test from 'node:test'
import assert from 'node:assert/strict'
import {relayGate} from '../src/relay7.ts'
test('per-hop approval scoped, never replayed and fails closed',async()=>{
 const g=relayGate(5000),c=new AbortController(),p={task:'summary',host:'codex',prompt:'sample'}
 const first=g.request('owner',p,c.signal)
 const {nonce}=g.view('owner')
 assert.equal(g.view('other'),null)
 assert.ok(!g.decide('other',nonce,true))
 assert.ok(!g.decide('owner','stale',true))
 assert.ok(g.decide('owner',nonce,true))
 assert.ok(await first)
 assert.ok(!g.decide('owner',nonce,true))
 assert.ok(!await relayGate(5).request('owner',p,c.signal))
 const next=g.request('owner',p,c.signal)
 c.abort()
 assert.ok(!await next)
})
