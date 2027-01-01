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
export function lessonIssue(error:unknown){
 const reason=error instanceof Error?error.message:''
 if(error instanceof Error&&['NotAllowedError','SecurityError','NotFoundError'].includes(error.name))return '폴더 접근 권한과 연결 상태를 확인하세요.'
 if(reason==='limit')return '32건 한도입니다. 최신 추천을 새 폴더로 이전하세요.'
 if(reason==='duplicate'||reason.includes('동시 변경')||reason==='changed')return '동시 변경입니다. 양쪽 기록을 보존한 뒤 최신 추천을 비교하세요.'
 if(reason==='기록 누락')return '이전 기록 누락 · 원래 폴더와 동기화 상태를 확인하세요.'
 if(reason==='invalid'||reason==='invalid lesson')return '만료 또는 잘못된 자료입니다. 유효한 백업을 확인하세요.'
 return '연결 이름, 암호 또는 암호화 파일의 손상을 확인하세요.'
}
export async function rotateLesson(value:number|null,pass:string,link:string,device:string){
 if(!link.trim())throw Error('invalid')
 const row={value,at:Date.now(),device,seq:1,previous:''}
 const sealed=await encode(row,pass,link.trim())
 const check=await decode(sealed,pass,link.trim())
 if(JSON.stringify(check)!==JSON.stringify(row))throw Error('invalid')
 return sealed
}
export function conflict8(rows:Lesson[]){
 const map=new Map(rows.map(r=>[r.device+'-'+r.seq,r]))
 if(map.size!==rows.length||rows.length>32)throw Error('duplicate')
 const parents=new Set<string>()
 for(const row of rows){
  const prior=map.get(row.previous)
  if(row.previous&&(!prior||prior.seq>=row.seq))throw Error('기록 누락')
  parents.add(row.previous)
 }
 return rows.filter(r=>!parents.has(r.device+'-'+r.seq))
}
export function selectLesson(rows:Lesson[]){
 const heads=conflict8(rows)
 if(heads.length>1)throw Error('동시 변경 · 다른 연결 이름으로 재시작하세요')
 return heads[0] as Lesson|undefined
}
