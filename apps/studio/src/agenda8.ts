import type {Run} from './web/workspaceData'
export type Note8={due?:string,waiting?:string}
export function agenda(rows:Run[],notes:Map<string,Note8>,now=new Date()){
 const tabs:Record<string,Run[]>={'오늘':[],'기한 초과':[],'자료 대기':[],'승인 대기 표시':[],'장기 정체':[],'미완료':[]}
 const date=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-')
 for(const r of rows){
  if(r.stage==='done')continue
  tabs['미완료'].push(r)
  const note=notes.get(r.slug)
  if(note?.due===date)tabs['오늘'].push(r)
  if(note?.due&&note.due<date)tabs['기한 초과'].push(r)
  if(note?.waiting==='data')tabs['자료 대기'].push(r)
  if(note?.waiting==='approval')tabs['승인 대기 표시'].push(r)
  if(+now-Date.parse(r.updatedAt||'')>=3*86400000)tabs['장기 정체'].push(r)
 }
 return tabs
}
