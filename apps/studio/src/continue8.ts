import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {jobFile} from './jobStore.ts'
import {readSnapshot} from './observer.ts'
import {revision8} from './bridge8.ts'
import {verdict} from './agentPolicy.ts'

export function grant8(db:DatabaseSync,job:string,scope:{slug:string,revision:string,until:number},answers:any[]){
 const summary=answers.find(a=>a.id==='summary'&&a.status==='succeeded')
 if(!summary||verdict(summary.output)!=='ACCEPT'||scope.until<=Date.now())return
 db.exec('CREATE TABLE IF NOT EXISTS ready8(job TEXT PRIMARY KEY,id TEXT UNIQUE,slug TEXT,revision TEXT,until INTEGER,used INTEGER)')
 const id=randomUUID()
 const inserted=db.prepare("INSERT OR IGNORE INTO ready8 SELECT id,?,?,?,?,0 FROM jobs WHERE id=? AND status='done' AND slug=?").run(id,scope.slug,scope.revision,scope.until,job,scope.slug)
 if(inserted.changes)return id
}
// Analysis is already committed. Never retry a paid call for an optional grant.
export function completed8(db:DatabaseSync,job:string,scope:Parameters<typeof grant8>[2],result:any){
 const {continuation,continuationWarning,...done}=result
 try{return {...done,continuation:grant8(db,job,scope,done.answers)}}
 catch{return {...done,continuationWarning:'분석 완료 · 인계 ID 발급 오류. 분석을 재실행하지 말고 원장을 확인하세요.'}}
}
export function take8(db:DatabaseSync,id:string,slug:string,rev:string,now=Date.now()){
 const row=db.prepare('UPDATE ready8 SET used=1 WHERE id=? AND slug=? AND revision=? AND until>? AND used=0 RETURNING until').get(id,slug,rev,now)
 if(!row)throw Error('인계 ID, 개정, 사용 및 만료 확인 필요')
 return Number(row.until)
}
export function consume8(root:string,id:string,slug:string){
 const current=readSnapshot(root).runs.find((r:{slug:string})=>r.slug===slug)
 if(!current||current.problems.length)throw Error('작업 확인 필요')
 const db=new DatabaseSync(jobFile(root,true))
 try{return take8(db,id,slug,revision8(current))}finally{db.close()}
}
// Optional deployment restrictions can only narrow an existing authorized plan.
export function allowed8(raw:string|undefined,stage:string,host:string,tool:'run'|'resume'|'next'){
 if(raw===undefined)return true
 try{
  const rules=JSON.parse(raw)
  return Array.isArray(rules)&&rules.some(r=>r?.stage===stage&&r.host===host&&Array.isArray(r.tools)&&r.tools.includes(tool))
 }catch{return false}
}
