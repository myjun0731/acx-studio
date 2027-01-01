import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {Worker,workerData,parentPort,isMainThread} from 'node:worker_threads'
import {randomUUID} from 'node:crypto'

const artifacts={analysis:'01-analysis.md',design:'02-design.md',tasks:'02-tasks.json',trace:'trace.json',state:'state.json'}
const slug=/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const limit=16*1024*1024

function directory(p:string){
 const st=fs.lstatSync(p,{throwIfNoEntry:false})
 if(!st)return false
 if(!st.isDirectory()||st.isSymbolicLink()||path.relative(p,fs.realpathSync.native(p)))throw Error('Unsafe directory')
 return true
}

export function readSnapshot(root:string){
 if(!directory(root))throw Error('Workspace unavailable')
 const base=path.join(root,'.sdlc')
 if(directory(base)){
  for(const entry of fs.readdirSync(base,{withFileTypes:true})){
   if(!entry.isDirectory()||!slug.test(entry.name))continue
   const dir=path.join(base,entry.name)
   if(directory(dir))directory(path.join(dir,'run'))
  }
 }
 const {snapshot}=createRequire(import.meta.url)('../../../plugins/sdlc/runner/api.cjs').dashboard
 const result=snapshot(root)
 for(const run of result.runs){
  run.documents=Object.fromEntries(Object.entries(artifacts).map(([kind,name])=>{
   const p=path.join(base,run.slug,name)
   try{
    const stat=fs.lstatSync(p,{throwIfNoEntry:false})
    if(stat?.isFile()&&stat.nlink===1&&!path.relative(p,fs.realpathSync.native(p)))return [kind,stat.mtimeMs+'-'+stat.size]
   }catch{}
   return [kind,null]
  }))
 }
 if(Buffer.byteLength(JSON.stringify(result))>limit)throw Error('Snapshot too large')
 return result
}

if(!isMainThread&&workerData?.acxSnapshot===true){
 parentPort!.on('message',()=>{
  try{parentPort!.postMessage(readSnapshot(workerData.root))}
  catch{parentPort!.postMessage(null)}
 })
}

// Request one snapshot at a time. Missed ticks never queue while a reader is busy.
export function observe(root:string,publish:(data:any)=>void,spawn=()=>new Worker(new URL(import.meta.url),{workerData:{acxSnapshot:true,root},execArgv:[]})):()=>void{
 let stopped=false, failures=0,seq=0
 let last:any={root:path.basename(root),runs:[],totals:{},problems:[]}
 let active:Worker|undefined, retry:NodeJS.Timeout|undefined, tick:NodeJS.Timeout|undefined, watchdog:NodeJS.Timeout|undefined
 function clear(){
  clearTimeout(tick)
  clearTimeout(watchdog)
  clearTimeout(retry)
  const old=active
  active=undefined
  if(old)void old.terminate()
 }
 function start(){
  if(stopped)return
  const epoch=randomUUID()
  let worker:Worker
  function fail(){
   if(stopped||active!==worker)return
   clear()
   const cooldown=failures>=5
   retry=setTimeout(start,cooldown?30000:1000*2**failures++)
   publish({...last,epoch,seq:++seq,apiVersion:1,freshness:'stale',problems:[...last.problems,cooldown?'Workspace unavailable, retrying in 30s':'Workspace unavailable']})
  }
  try{
   worker=spawn()
   active=worker
  }catch{fail();return}
  worker.on('error',fail)
  worker.on('exit',fail)
  let requested=0
  function request(){
   requested=Date.now()
   worker.postMessage('snapshot')
  }
  worker.on('message',value=>{
   if(stopped||active!==worker)return
   if(!Array.isArray(value?.runs))return fail()
   failures=0
   last=value
   clearTimeout(watchdog)
   watchdog=setTimeout(fail,6000)
   tick=setTimeout(request,Math.max(0,2000-(Date.now()-requested)))
   publish({...value,epoch,seq:++seq,apiVersion:1,freshness:'live'})
  })
  watchdog=setTimeout(fail,6000)
  request()
 }
 start()
 return ()=>{stopped=true;clear()}
}
