import {failures} from './assistant.ts'
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {readSnapshot} from './observer.ts'

export function registered(value:string){
 const roots=JSON.parse(value)
 if(!Array.isArray(roots)||roots.length>8)throw Error('Expected up to eight trusted local projects')
 return [...new Set<string>(roots.map(root=>{
  if(typeof root!=='string'||!path.isAbsolute(root)||/^[\\/]{2}/.test(root))throw Error('Local roots only')
  return path.resolve(root)
 }))]
}
export function overview(root:string){
 if(path.relative(root,fs.realpathSync(root))||fs.lstatSync(root).isSymbolicLink())throw Error('Linked path')
 const {runs}=readSnapshot(root)
 return {id:createHash('sha256').update(root).digest('hex'),name:path.basename(root),
  at:new Date().toISOString(),total:runs.length,
  issues:runs.filter((r:any)=>r.problems?.length||failures(r.failedSteps)>0).length,
  active:runs.filter((r:any)=>r.stage!=='done').length}
}
if(!isMainThread&&workerData?.portfolio){
 try{parentPort!.postMessage(overview(workerData.portfolio))}
 catch{parentPort!.postMessage(null)}
}
export function query(root:string){
 return new Promise<ReturnType<typeof overview>|null>(resolve=>{
  const worker=new Worker(new URL(import.meta.url),{workerData:{portfolio:root},execArgv:[]})
  const finish=(value:any)=>{clearTimeout(timeout);resolve(value);void worker.terminate()}
  const timeout=setTimeout(()=>finish(null),5000)
  worker.once('message',finish)
  worker.once('error',()=>finish(null))
 })
}
