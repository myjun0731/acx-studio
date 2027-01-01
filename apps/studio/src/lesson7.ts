import {lessons} from './review7.ts'
import {seal,openCard} from './memory.ts'

export type Lesson={value:number|null,at:number,device:string,seq:number,previous:string}
export async function encode(row:Lesson,pass:string,link:string){
 return seal({decision:JSON.stringify(row),source:'review',revision:'1',until:new Date(Date.now()+90*86400000).toISOString()},pass,'lesson:'+link)
}
export async function decode(file:Blob,pass:string,link:string){
 const card=await openCard(file,pass,'lesson:'+link,'1')
 const r=JSON.parse(card.decision)
 if(card.source!=='review'||!(r.value===null||Number.isInteger(r.value)&&typeof lessons[r.value]==='string')||
 !Number.isSafeInteger(r.at)||r.at>Date.now()+60000||r.at<Date.now()-90*86400000||
 !Number.isSafeInteger(r.seq)||r.seq<1||!['A','B'].includes(r.device)||typeof r.previous!=='string'||!/^([AB]-[0-9]+)?$/.test(r.previous))throw Error('invalid lesson')
 return r as Lesson
}
export function selectLesson(rows:Lesson[]){
 const map=new Map(rows.map(r=>[r.device+'-'+r.seq,r]))
 if(map.size!==rows.length)throw Error('duplicate')
 const parents=new Set<string>()
 for(const r of rows){
  if(!r.previous)continue
  const base=map.get(r.previous)
  if(!base||base.seq>=r.seq)throw Error('기록 누락')
  parents.add(r.previous)
 }
 const heads=rows.filter(r=>!parents.has(r.device+'-'+r.seq))
 if(heads.length>1)throw Error('동시 변경 · 다른 연결 이름으로 재시작하세요')
 return heads[0] as Lesson|undefined
}
