import {createHash} from 'node:crypto'
export function watcher(db){
 db.exec(`PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS watchGrant(id INTEGER PRIMARY KEY, slug TEXT, revision INTEGER, until INTEGER, result TEXT);
 CREATE TABLE IF NOT EXISTS priorGrant8(slug TEXT,revision INTEGER,until INTEGER,result TEXT);
 CREATE TRIGGER IF NOT EXISTS archiveGrant8 BEFORE DELETE ON watchGrant WHEN OLD.result IS NOT NULL BEGIN
 INSERT INTO priorGrant8 VALUES(OLD.slug,OLD.revision,OLD.until,OLD.result);
 DELETE FROM priorGrant8 WHERE rowid NOT IN (SELECT rowid FROM priorGrant8 ORDER BY rowid DESC LIMIT 32);
 END;
 CREATE TABLE IF NOT EXISTS watch7(id INTEGER PRIMARY KEY, owner TEXT, expires INTEGER, stopped INTEGER, last TEXT);
 INSERT OR IGNORE INTO watch7 VALUES(1,'',0,0,'')`)
 const status=()=>db.prepare('SELECT * FROM watch7 WHERE id=1').get()
 return {
  status,
  stop:()=>db.exec("BEGIN IMMEDIATE;UPDATE watch7 SET owner='',expires=0,stopped=1;DELETE FROM watchGrant;COMMIT"),
  grant(slug,revision,until,now=Date.now()){
   if(typeof slug!=='string'||!/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(slug)||!Number.isSafeInteger(revision)||revision<1||!Number.isSafeInteger(until)||until<=now||until>now+86400000)throw Error('위임 범위 확인')
   db.prepare('DELETE FROM watchGrant WHERE until<=? OR result IS NOT NULL').run(now)
   if(this.result())throw Error('기존 활성 위임을 먼저 회수하세요.')
   if(!db.prepare('INSERT INTO watchGrant SELECT 1,?,?,?,NULL FROM watch7 WHERE stopped=0').run(slug,revision,until).changes)throw Error('중지됨')
  },
  result:()=>db.prepare('SELECT * FROM watchGrant').get(),
  revoke:()=>db.exec('DELETE FROM watchGrant'),
  run(id,runs,now=Date.now()){
   const g=this.result()
   if(!g||g.result||g.until<=now)return false
   const r=runs.find(r=>r.slug===g.slug)
   if(!r||r.revision!==g.revision||r.problems.length)return false
   const report=JSON.stringify({at:now,failures:Number(r.failedSteps)||0,analysis:!!r.documents?.analysis,design:!!r.documents?.design,trace:!!r.documents?.trace})
   return db.prepare('UPDATE watchGrant SET result=? WHERE result IS NULL AND slug=? AND revision=? AND until=? AND until>? AND EXISTS(SELECT 1 FROM watch7 WHERE owner=? AND stopped=0 AND expires>?)').run(report,g.slug,g.revision,g.until,now,id,now).changes===1
  },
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
