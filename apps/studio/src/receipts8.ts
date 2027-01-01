import {DatabaseSync} from 'node:sqlite'
import {protect} from './vault7.ts'
export function receipts(db:DatabaseSync){
 db.exec('CREATE TABLE IF NOT EXISTS steps8(job TEXT,step TEXT,state TEXT,body TEXT,PRIMARY KEY(job,step))')
 return {
  reserve(job:string,step:string){
   db.prepare("INSERT INTO steps8 VALUES(?,?,'inflight',NULL)").run(job,step)
  },
  receive(job:string,step:string,text:string,save=false){
   const body=save?protect(Buffer.from(JSON.stringify([job,step,text])).toString('base64'),false):null
   if(!db.prepare("UPDATE steps8 SET state='received',body=? WHERE job=? AND step=? AND state='inflight'").run(body,job,step).changes)throw Error('No reservation')
  },
  read(job:string,step:string){
   const row=db.prepare('SELECT * FROM steps8 WHERE job=? AND step=?').get(job,step)
   if(!row?.body)return
   const [j,s,text]=JSON.parse(Buffer.from(protect(String(row.body),true),'base64').toString())
   if(job!==j||step!==s)throw Error('Scope mismatch')
   return text as string
  },
  resume(job:string,steps:string[]){
   const records=db.prepare('SELECT step,state,body IS NOT NULL AS saved FROM steps8 WHERE job=?').all(job)
   if(!records.length||records.some(r=>r.state!=='received'||!r.saved||!steps.includes(String(r.step))))return false
   // Claim once. Never take a live, old-format or ambiguous job.
   return db.prepare("UPDATE jobs SET status='pending' WHERE id=? AND status='interrupted8'").run(job).changes===1
  },
  closeUnknown(job:string){
   db.prepare("UPDATE steps8 SET state='unknown' WHERE job=? AND state='inflight'").run(job)
  },
  summary(job:string){
   return db.prepare('SELECT step,state FROM steps8 WHERE job=?').all(job)
  }
 }
}
