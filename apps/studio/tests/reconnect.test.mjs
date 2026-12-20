import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {snapshotSink} from '../src/server.ts'
import {observe} from '../src/observer.ts'

test('slow SSE connection coalesces to latest and releases pending drain on close',()=>{
 const frames=[]
 const res=Object.assign(new EventEmitter(),{writableNeedDrain:true,write:f=>frames.push(f)})
 const send=snapshotSink(res)
 for(let seq=1;seq<=100;seq++)send({seq})
 assert.equal(res.listenerCount('drain'),1)
 assert.equal(frames.length,0)
 res.writableNeedDrain=false
 res.emit('drain')
 assert.deepEqual(frames,['event: snapshot\ndata: {"seq":100}\n\n'])
 res.writableNeedDrain=true
 send({seq:101})
 res.emit('close')
 assert.equal(res.listenerCount('drain'),0)
 res.emit('drain')
 assert.equal(frames.length,1)
})

test('observer resumes after cooldown and resets backoff after recovery',t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 const events=[]
 const worker=Object.assign(new EventEmitter(),{postMessage(){},terminate(){}})
 let attempts=0
 const stop=observe('.',e=>events.push(e),()=>{
  if(++attempts<=6)throw Error('offline')
  return worker
 })
 for(const ms of [1000,2000,4000,8000,16000])t.mock.timers.tick(ms)
 assert.equal(events.length,6)
 assert.equal(events.at(-1).freshness,'stale')
 t.mock.timers.tick(29999)
 assert.equal(attempts,6)
 t.mock.timers.tick(1)
 assert.equal(attempts,7)
 worker.emit('message',{runs:[],problems:[]})
 assert.equal(events.at(-1).freshness,'live')
 worker.emit('error',Error('offline'))
 t.mock.timers.tick(1000)
 assert.equal(attempts,8)
 stop()
 t.mock.timers.tick(60000)
 assert.equal(attempts,8)
})
