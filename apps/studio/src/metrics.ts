import type {ServerResponse} from 'node:http'
import {performance} from 'node:perf_hooks'

// Privacy-safe, bounded operational metrics.
// Only aggregate numbers are kept: no paths, slugs, query strings, addresses,
// member names or per-request timestamps. Memory use is fixed by the window size.

export type StatusClass='2xx'|'3xx'|'4xx'|'5xx'

export type Health={
 status:'ok'|'degraded'
 apiVersion:1
 uptimeSeconds:number
 requests:{
  total:number
  inFlight:number
  aborted:number
  byClass:Record<StatusClass,number>
 }
 errors:{
  /** Responses with status >= 500 since start. */
  total:number
  /** 5xx responses among the last `latencyMs.samples` completed requests. */
  recent:number
  /** recent / samples, 0 when there are no samples. */
  recentRate:number
 }
 latencyMs:{
  /** Ring buffer capacity (most recent completed non-stream requests). */
  window:number
  samples:number
  p50:number|null
  p90:number|null
  p95:number|null
  p99:number|null
  max:number|null
 }
 streams:{open:number,total:number}
 memory:{
  rssBytes:number
  heapUsedBytes:number
  heapTotalBytes:number
  externalBytes:number
  arrayBuffersBytes:number
 }
}

export type Tracker={
 /** Mark the response as a long-lived stream: excluded from latency samples. */
 stream():void
}

export type Metrics={
 track(res:ServerResponse):Tracker
 health():Health
}

const MAX=Number.MAX_SAFE_INTEGER
const inc=(n:number)=>n<MAX?n+1:MAX
const round=(n:number)=>Math.round(n*1000)/1000
/** Degraded when at least this share of recent requests failed with 5xx. */
const DEGRADED_RATE=0.05
const DEGRADED_MIN_SAMPLES=20

export function createMetrics(window=1024,now:()=>number=()=>performance.now()):Metrics{
 if(!Number.isInteger(window)||window<1||window>65536)throw RangeError('window')
 const started=now()
 const latency=new Float64Array(window)
 const failed=new Uint8Array(window)
 let next=0,filled=0,recentErrors=0
 let total=0,inFlight=0,aborted=0,errors=0,openStreams=0,streamTotal=0
 const byClass:Record<StatusClass,number>={'2xx':0,'3xx':0,'4xx':0,'5xx':0}

 function record(ms:number,status:number){
  const bad=status>=500?1:0
  if(filled===window)recentErrors-=failed[next]
  else filled++
  latency[next]=ms<0||!Number.isFinite(ms)?0:ms
  failed[next]=bad
  recentErrors+=bad
  next=(next+1)%window
 }

 function track(res:ServerResponse):Tracker{
  const begin=now()
  let streaming=false
  total=inc(total)
  inFlight++
  res.once('close',()=>{
   inFlight--
   if(streaming)openStreams--
   // A stream normally ends by client disconnect, which is not an abort.
   else if(!res.writableFinished){aborted=inc(aborted);return}
   const status=res.statusCode
   const cls:StatusClass|undefined=status>=500?'5xx':status>=400?'4xx':status>=300?'3xx':status>=200?'2xx':undefined
   if(cls)byClass[cls]=inc(byClass[cls])
   if(status>=500)errors=inc(errors)
   if(!streaming)record(now()-begin,status)
  })
  return {stream(){
   if(streaming)return
   streaming=true
   openStreams++
   streamTotal=inc(streamTotal)
  }}
 }

 function health():Health{
  // Sorting a bounded copy keeps the hot path O(1); only this owner call pays O(n log n).
  const sorted=latency.slice(0,filled).sort()
  const at=(p:number)=>filled?round(sorted[Math.min(filled-1,Math.ceil(p*filled)-1)]):null
  const recentRate=filled?recentErrors/filled:0
  const mem=process.memoryUsage()
  return {
   status:filled>=DEGRADED_MIN_SAMPLES&&recentRate>=DEGRADED_RATE?'degraded':'ok',
   apiVersion:1,
   uptimeSeconds:Math.floor((now()-started)/1000),
   requests:{total,inFlight,aborted,byClass:{...byClass}},
   errors:{total:errors,recent:recentErrors,recentRate:round(recentRate)},
   latencyMs:{window,samples:filled,p50:at(.5),p90:at(.9),p95:at(.95),p99:at(.99),max:filled?round(sorted[filled-1]):null},
   streams:{open:openStreams,total:streamTotal},
   memory:{rssBytes:mem.rss,heapUsedBytes:mem.heapUsed,heapTotalBytes:mem.heapTotal,externalBytes:mem.external,arrayBuffersBytes:mem.arrayBuffers},
  }
 }

 return {track,health}
}
