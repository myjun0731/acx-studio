import {parentPort,workerData} from 'node:worker_threads'
import {integrate} from './integration.ts'
import {mask} from './devtools.ts'
const {root,action,ids,token}=workerData
const r:any=integrate(root,action,ids,token,true)
parentPort!.postMessage({head:r.head,base:r.base,approval:r.approval,passed:r.passed,
 changes:mask(String(r.changes||'').slice(0,12000)),merged:r.merged,removed:!!r.removed})
