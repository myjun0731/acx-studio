import {advise} from './watch7.mjs'
export function rule8(raw){
 const rule=JSON.parse(raw)
 if(!Number.isInteger(rule.hour)||rule.hour<8||rule.hour>20||!Array.isArray(rule.days)||!rule.days.length||
 !rule.days.every(d=>Number.isInteger(d)&&d>=0&&d<=6)||!Number.isSafeInteger(rule.until)||
 ![1,2,4].includes(rule.parallel)||!Array.isArray(rule.exclude)||!rule.exclude.every(s=>typeof s==='string')||
 !Array.isArray(rule.skip)||!rule.skip.every(s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)))throw Error('자동 준비 조건 확인')
 return rule
}
export function schedule8(rule,now){
 const day=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-')
 if(+now>=rule.until||now.getHours()!==rule.hour||!rule.days.includes(now.getDay())||rule.skip.includes(day))return
 return day
}
export async function prepare8(rule,runs,now){
 const day=schedule8(rule,now)
 if(!day)return
 const {orchestrate}=await import('./orchestrate.ts')
 const open=runs.filter(r=>r.stage!=='done'&&r.failedSteps>0&&!rule.exclude.includes(r.slug))
 const rows=[]
 for(let start=0;start<open.length;start+=12){
  const batch=open.slice(start,start+12)
  const work=batch.map((r,i)=>({id:'r'+i,role:'로컬 점검',host:'codex',prompt:'local',dependsOn:[],exclusive:[r.slug]}))
  const res=await orchestrate(work,async t=>JSON.stringify(advise([batch[Number(t.id.slice(1))]],3,[],+now)[0]??null),{concurrency:rule.parallel})
  if(res.status!=='succeeded')throw Error('로컬 준비 실패')
  for(const t of work){
   const value=JSON.parse(res.tasks[t.id].output)
   if(value)rows.push(value)
  }
 }
 return {day,rows}
}
export function publish8(db,owner,data,rule,now){
 if(!data||schedule8(rule,now)!==data.day)return false
 db.exec('CREATE TABLE IF NOT EXISTS reminders8(day TEXT PRIMARY KEY, count INTEGER)')
 return db.prepare('INSERT OR IGNORE INTO reminders8 SELECT ?,? FROM watch7 WHERE owner=? AND stopped=0 AND expires>?').run(data.day,data.rows.length,owner,+now).changes===1
}
