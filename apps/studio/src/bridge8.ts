import {delivery,formats} from './delivery.ts'
import {policy} from './agentPolicy.ts'
import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
type Unit={id:string,slug:string,revision:string}
type Evidence={observations:{id:string,summary:string}[],pending:{id:string}[]}
export function bridge(plan:{id:string,goal:string,until:number,batches:Unit[][]},result:Evidence,slug:string,format:string){
 const units=plan.batches.flat().filter(u=>u.slug===slug)
 const rows=result.observations.filter(r=>units.some(u=>u.id===r.id))
 if(!rows.length||!formats.includes(format)||units.some(u=>u.revision!==units[0].revision))throw Error('대상과 근거 확인')
 const request=JSON.stringify({goal:plan.goal,observations:rows,pending:units.filter(u=>!rows.some(r=>r.id===u.id)).map(u=>u.id)})
 const draft=delivery(request,format,4)
 return {...draft,schema:'studio.handoff/8',minimum:'8.0.0',scope:{id:plan.id,slug,until:plan.until,revision:units[0].revision}}
}
export function revision8(r:any){
 return createHash('sha256').update(JSON.stringify([r.revision,r.stage,r.failedSteps,r.documents])).digest('hex')
}
export function validate8(raw:any,slug:string,row:any){
 const scope=raw.scope
 if(!scope||typeof scope.id!=='string'||!/^[-a-z0-9]{1,60}$/.test(scope.id)||!row||row.problems.length||scope.slug!==slug||revision8(row)!==scope.revision||!Number.isSafeInteger(scope.until)||scope.until<=Date.now()||scope.until>Date.now()+86400000||policy(raw).cap!==4)throw Error('목표 인계 범위 만료 또는 변경')
 return {id:scope.id,slug,until:scope.until,revision:scope.revision}
}
export function claim8(db:DatabaseSync,id:string,job:string){
 db.exec('CREATE TABLE IF NOT EXISTS handoff8(goal TEXT PRIMARY KEY,job TEXT)')
 db.prepare('INSERT OR IGNORE INTO handoff8 VALUES(?,?)').run(id,job)
 if(db.prepare('SELECT job FROM handoff8 WHERE goal=?').get(id)?.job!==job)throw Error('이미 승인된 목표 · 한도 확인 필요')
}
