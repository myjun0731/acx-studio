import {DatabaseSync} from 'node:sqlite'
import {jobFile} from './jobStore.ts'
import {timeline} from './review7.ts'
import type {Run} from './web/workspaceData'

export function learn8(r:Run,now:number){
 const stages=new Map<string,{pending:boolean,cycles:number,counter:number}>()
 const events=(r.events??[]).filter(e=>e.kind==='step'&&e.stage!=='other'&&Date.parse(e.at)<=now).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))
 for(const e of events){
  const row=stages.get(e.stage)??{pending:false,cycles:0,counter:0}
  if(e.outcome==='error'){
   if(row.cycles)row.counter++
   row.pending=true
  }else if(e.outcome==='ok'&&row.pending){row.cycles++;row.pending=false}
  stages.set(e.stage,row)
 }
 return [...stages].map(([stage,x])=>({stage,...x,candidate:x.cycles>=2&&!x.pending&&x.counter===1}))
}
export function report8(rows:Run[],now=new Date()){
 const selected=rows.filter(r=>/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(r.slug))
 const lines=['# 업무 인계 · '+now.toISOString(),...timeline(selected,0,now),'## 복습 후보와 반례']
 for(const r of selected){
  for(const a of learn8(r,+now)){
   if(a.cycles||a.pending)lines.push('- '+r.slug+' / '+a.stage+' · 실패 뒤 성공 '+a.cycles+'회 · 재발 '+a.counter+'회 · '+(a.pending?'미해결':a.candidate?'재시험 절차 검토 후보':'원인 대조 필요'))
  }
 }
 lines.push('## 다음 접속')
 for(const r of selected.filter(r=>r.stage!=='done'))lines.push('- '+r.slug+' · '+(r.problems.length?'자료 상태 확인':learn8(r,+now).some(s=>s.pending)?'실패 재현 후 원인 확인':'현재 개정과 다음 승인 단계 확인'))
 return lines.join('\n')
}
export function archive8(db:DatabaseSync,owner:string,rows:Run[],now=Date.now()){
 if(rows.some(r=>!r.updatedAt||!Number.isFinite(Date.parse(r.updatedAt))||now-Date.parse(r.updatedAt)<900000))return false
 if(!rows.length)return false
 const date=new Date(now)
 const day=[date.getFullYear(),date.getMonth()+1,date.getDate()].join('-')
 db.exec('CREATE TABLE IF NOT EXISTS idle8(day TEXT PRIMARY KEY,at INTEGER,body TEXT)')
 const latest=db.prepare("SELECT at FROM idle8 WHERE day=?").get(day)
 if(latest&&rows.every(r=>Date.parse(r.updatedAt!)<=Number(latest.at)))return false
 const content=report8(rows,date)
 if(Buffer.byteLength(content)>500000)throw Error('인계 기록 크기 초과')
 const n=db.prepare('INSERT OR REPLACE INTO idle8 SELECT ?,?,? FROM watch7 WHERE owner=? AND stopped=0 AND expires>?').run(day,now,content,owner,now)
 if(n.changes)db.prepare('DELETE FROM idle8 WHERE at<?').run(now-30*86400000)
 return !!n.changes
}
export function latest8(root:string){
 const db=new DatabaseSync(jobFile(root,false),{readOnly:true})
 try{return db.prepare('SELECT at,body FROM idle8 WHERE at>? ORDER BY at DESC LIMIT 1').get(Date.now()-30*86400000)}
 finally{db.close()}
}
