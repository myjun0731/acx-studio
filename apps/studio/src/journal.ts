import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'

// Keep the 4.x table allowlist intact. No prompts, file contents or session keys.
export function journal(db:DatabaseSync,base:string){
 const file=path.join(base,'assistant.sqlite')
 for(const suffix of ['','-wal','-shm','-journal']){
  const stat=fs.lstatSync(file+suffix,{throwIfNoEntry:false})
  if(stat&&(!stat.isFile()||stat.nlink!==1))throw Error('Unsafe journal path')
 }
 if(!fs.existsSync(file))fs.closeSync(fs.openSync(file,'wx',0o600))
 db.prepare('ATTACH DATABASE ? AS aid').run(file)
 db.exec(`
 CREATE TABLE IF NOT EXISTS aid.requests(id TEXT PRIMARY KEY,stamp TEXT,action TEXT);
 CREATE TABLE IF NOT EXISTS aid.audit(seq INTEGER PRIMARY KEY,stamp TEXT,actor TEXT,action TEXT,status TEXT);
 CREATE TABLE IF NOT EXISTS aid.daily(day TEXT,slug TEXT,summary TEXT,PRIMARY KEY(day,slug));
 DELETE FROM aid.audit WHERE stamp < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days');
 DELETE FROM aid.daily WHERE day<date('now','-30 days');
 DELETE FROM aid.requests WHERE stamp<date('now','-30 days') AND id IN
 (SELECT id FROM main.receipts WHERE status NOT IN ('pending','unknown'));`)
 function record(id:string,action:string){
  db.prepare('INSERT INTO aid.requests VALUES(?,?,?)').run(id,new Date().toISOString(),action)
 }
 function audit(actor:string,action:string,status:string){
  db.prepare('INSERT INTO aid.audit(stamp,actor,action,status) VALUES(?,?,?,?)')
   .run(new Date().toISOString(),actor,/^[a-z-]{1,32}$/.test(action)?action:'other',status)
 }
 function reflect(){
  // Refresh closed UTC days, including missed days. Human notes never live here.
  db.exec(`INSERT INTO aid.daily(day,slug,summary)
   SELECT substr(q.stamp,1,10),r.slug,
   '## '||substr(q.stamp,1,10)||' · '||r.slug||char(10)||
   '요청 '||count(*)||'건 · 처리 성공 '||sum(r.status='done')||'건 · 실패 '||sum(r.status='failed')||
   '건 · 미확정 '||sum(r.status IN ('pending','unknown'))||'건'||char(10)||
   '복습 질문 · '||CASE WHEN sum(r.status IN ('pending','unknown'))>0 THEN '다시 보내기 전에 확인할 영수증은?'
   WHEN sum(r.status='failed')>0 THEN '실패한 작업의 전제 조건이 충족됐나요?' ELSE '처리 결과가 목표를 달성했다는 시험 근거가 있나요?' END
   FROM aid.requests q JOIN main.receipts r USING(id)
   WHERE q.stamp>=date('now','-30 days') AND q.stamp<date('now')
   GROUP BY substr(q.stamp,1,10),r.slug
   ON CONFLICT(day,slug) DO UPDATE SET summary=excluded.summary`)
 }
 function timeline(slug:string){
  return {
   recent:db.prepare('SELECT q.stamp,q.action,r.status FROM main.receipts r LEFT JOIN aid.requests q USING(id) WHERE r.slug=? ORDER BY r.rowid DESC LIMIT 250').all(slug),
   pending:db.prepare("SELECT id,status FROM main.receipts WHERE slug=? AND status IN ('pending','unknown')").all(slug),
   notes:db.prepare('SELECT summary FROM aid.daily WHERE slug=? ORDER BY day DESC LIMIT 30').all(slug),
   audit:db.prepare('SELECT stamp,action,status FROM aid.audit ORDER BY seq DESC LIMIT 30').all()
  }
 }
 reflect()
 return {record,audit,timeline,reflect}
}
