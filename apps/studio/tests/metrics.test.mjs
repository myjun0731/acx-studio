import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {once} from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createMetrics} from '../src/metrics.ts'
import {studio} from '../src/server.ts'

function fakeRes(status=200){
 const res=new EventEmitter()
 res.statusCode=status
 res.writableFinished=false
 res.finish=()=>{res.writableFinished=true;res.emit('close')}
 res.abort=()=>res.emit('close')
 return res
}
function clock(){
 let t=0
 const now=()=>t
 now.advance=ms=>{t+=ms}
 return now
}

test('percentiles, classes and in-flight counts',()=>{
 const now=clock()
 const m=createMetrics(100,now)
 const empty=m.health()
 assert.equal(empty.latencyMs.p50,null)
 assert.equal(empty.status,'ok')
 for(let i=1;i<=100;i++){
  const res=fakeRes(i%10===0?404:200)
  m.track(res)
  now.advance(i)
  res.finish()
  now.advance(-i)
 }
 const pending=fakeRes()
 m.track(pending)
 const h=m.health()
 assert.equal(h.requests.total,101)
 assert.equal(h.requests.inFlight,1)
 assert.deepEqual(h.requests.byClass,{'2xx':90,'3xx':0,'4xx':10,'5xx':0})
 assert.equal(h.latencyMs.samples,100)
 assert.equal(h.latencyMs.p50,50)
 assert.equal(h.latencyMs.p90,90)
 assert.equal(h.latencyMs.p99,99)
 assert.equal(h.latencyMs.max,100)
 pending.abort()
 assert.equal(m.health().requests.aborted,1)
 assert.equal(m.health().requests.inFlight,0)
 assert.equal(m.health().latencyMs.samples,100,'aborted requests are not latency samples')
})

test('window is bounded and recent errors roll off',()=>{
 const now=clock()
 const m=createMetrics(32,now)
 for(let i=0;i<32;i++){const r=fakeRes(500);m.track(r);r.finish()}
 let h=m.health()
 assert.equal(h.errors.total,32)
 assert.equal(h.errors.recent,32)
 assert.equal(h.errors.recentRate,1)
 assert.equal(h.status,'degraded')
 for(let i=0;i<1000;i++){const r=fakeRes(200);m.track(r);r.finish()}
 h=m.health()
 assert.equal(h.latencyMs.samples,32)
 assert.equal(h.latencyMs.window,32)
 assert.equal(h.errors.total,32)
 assert.equal(h.errors.recent,0)
 assert.equal(h.status,'ok')
 assert.throws(()=>createMetrics(0))
 assert.throws(()=>createMetrics(1e9))
})

test('streams are counted but excluded from latency',()=>{
 const now=clock()
 const m=createMetrics(8,now)
 const r=fakeRes(200)
 m.track(r).stream()
 assert.equal(m.health().streams.open,1)
 now.advance(60000)
 r.finish()
 const h=m.health()
 assert.deepEqual(h.streams,{open:0,total:1})
 assert.equal(h.latencyMs.samples,0)
 assert.equal(h.requests.byClass['2xx'],1)
})

test('owner-only GET /v1/health over the real service',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-metrics-'))
 const slug='private-slug-x9'
 fs.mkdirSync(path.join(root,'.sdlc',slug),{recursive:true})
 fs.writeFileSync(path.join(root,'.sdlc',slug,'state.json'),JSON.stringify({stage:'test',request:'secret request text',history:[]}))
 const {server,ticket}=studio(root)
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 t.after(()=>{server.closeAllConnections();server.close();fs.rmSync(root,{recursive:true,force:true})})
 const url='http://127.0.0.1:'+server.address().port
 const login=key=>fetch(url+'/session',{method:'POST',headers:{'X-Token':key}})
 const owner={cookie:(await login(ticket)).headers.get('set-cookie').split(';')[0]}
 const control={...owner,origin:url,'x-studio':'control','content-type':'application/json'}
 const invite=await (await fetch(url+'/v1/team',{method:'POST',headers:control,body:JSON.stringify({name:'Viewer',role:'viewer'})})).json()
 const viewer={cookie:(await login(invite.ticket)).headers.get('set-cookie').split(';')[0]}

 await t.test('access control',async()=>{
  assert.equal((await fetch(url+'/v1/health')).status,401)
  assert.equal((await fetch(url+'/v1/health',{headers:viewer})).status,403)
  assert.equal((await fetch(url+'/v1/health',{headers:{...owner,origin:'https://example.org'}})).status,403)
  assert.equal((await fetch(url+'/v1/health',{headers:control,method:'POST'})).status,405)
 })

 await t.test('shape and privacy under concurrent load',async()=>{
  const before=(await (await fetch(url+'/v1/health',{headers:owner})).json()).requests.total
  // Bound simultaneous sockets to the local team size. Windows refuses bursts
  // of 300 new sockets even on a bare Node HTTP server.
  for(let batch=0;batch<10;batch++){
   await Promise.all(Array.from({length:30},async(_,i)=>{
    const response=await fetch(url+(i%3?'/v1/runs':'/v1/runs/'+slug+'/artifacts/analysis'),{headers:owner})
    await response.arrayBuffer()
   }))
  }
  const res=await fetch(url+'/v1/health',{headers:owner})
  assert.equal(res.status,200)
  assert.equal(res.headers.get('cache-control'),'no-store')
  const text=await res.text()
  const h=JSON.parse(text)
  assert.equal(h.apiVersion,1)
  assert.ok(h.requests.total>=before+300)
  assert.ok(h.requests.byClass['2xx']>=200)
  assert.ok(h.requests.byClass['4xx']>=100,'missing artifact yields 422')
  assert.equal(h.errors.total,0)
  assert.ok(h.latencyMs.samples<=h.latencyMs.window)
  for(const k of ['p50','p90','p95','p99','max'])assert.equal(typeof h.latencyMs[k],'number')
  assert.ok(h.latencyMs.p50<=h.latencyMs.p99&&h.latencyMs.p99<=h.latencyMs.max)
  for(const k of ['rssBytes','heapUsedBytes','heapTotalBytes','externalBytes','arrayBuffersBytes'])assert.ok(Number.isFinite(h.memory[k]))
  assert.deepEqual(Object.keys(h).sort(),['apiVersion','errors','latencyMs','memory','requests','status','streams','uptimeSeconds'])
  for(const leak of [slug,'secret request',root,path.basename(root),'Viewer','127.0.0.1',ticket])assert.ok(!text.includes(leak),'leaked '+leak)
 })

 await t.test('event streams tracked separately',async()=>{
  const stream=await fetch(url+'/v1/events',{headers:owner})
  const reader=stream.body.getReader()
  await reader.read()
  assert.equal((await (await fetch(url+'/v1/health',{headers:owner})).json()).streams.open,1)
  await reader.cancel()
  let open=1
  for(let i=0;i<50&&open;i++){
   await new Promise(r=>setTimeout(r,10))
   open=(await (await fetch(url+'/v1/health',{headers:owner})).json()).streams.open
  }
  assert.equal(open,0)
 })
})
