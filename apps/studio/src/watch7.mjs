import {createHash} from 'node:crypto'
export function watcher(db){
 db.exec(`PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS watch7(id INTEGER PRIMARY KEY, owner TEXT, expires INTEGER, stopped INTEGER, last TEXT);
 INSERT OR IGNORE INTO watch7 VALUES(1,'',0,0,'')`)
 const status=()=>db.prepare('SELECT * FROM watch7 WHERE id=1').get()
 return {
  status,
  stop:()=>db.exec("UPDATE watch7 SET owner='',expires=0,stopped=1"),
  reset:()=>db.exec("UPDATE watch7 SET stopped=0 WHERE owner=''"),
  release:id=>db.prepare("UPDATE watch7 SET owner='',expires=0 WHERE owner=?").run(id),
  claim:(id,t)=>db.prepare('UPDATE watch7 SET owner=?,expires=? WHERE stopped=0 AND (expires<=? OR owner=?)').run(id,t+90000,t,id).changes===1,
  publish(id,t,data){
   const digest=createHash('sha256').update(JSON.stringify(data)).digest('hex')
   return db.prepare('UPDATE watch7 SET last=? WHERE stopped=0 AND owner=? AND expires>? AND last<>?').run(digest,id,t,digest).changes===1
  }
 }
}
export function advise(runs,level,excluded,now){
 if(![1,2,3].includes(level))throw Error('S1-S3 only')
 return runs.filter(r=>!excluded.includes(r.slug)).flatMap(r=>{
  const reasons=[]
  if(r.failedSteps>0)reasons.push(r.failedSteps>1?'반복 실패':'실패')
  if(r.problems.length)reasons.push('상태 점검')
  if(!r.documents?.analysis)reasons.push('분석 문서 누락')
  if(r.stage!=='done'&&now-Date.parse(r.updatedAt)>86400000)reasons.push('하루 이상 정체')
  if(!reasons.length)return []
  return [{slug:r.slug,revision:r.revision,reasons,...(level>=2?{next:'현재 개정과 근거 대조'}:{}),...(level===3?{draft:reasons.join(', ')+' 원인과 복구 후 확인할 항목을 정리해 주세요.'}:{})}]
 })
}
