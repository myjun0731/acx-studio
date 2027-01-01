import {triage,criteria,restricted} from './assistant.ts'
type Ref={slug:string,updatedAt:string|null}
export function outline(goal:string,current:string,recent:Ref[],now=new Date()){
 const g=goal.normalize('NFKC').trim()
 const base=triage(g,current)
 const hold=(question:string,candidates:string[]=[])=>({mode:'ask',target:'',question,candidates,checks:[] as string[]})
 if(base.mode==='deny')return {...hold(base.note),mode:'deny'}
 const yesterday=new Date(now)
 yesterday.setDate(now.getDate()-1)
 const candidates=recent.filter(x=>x.updatedAt&&new Date(x.updatedAt).toDateString()===yesterday.toDateString()).map(x=>x.slug)
 if(/취소|하지\s*마|아니고|말고|중단해/.test(g))return hold('기존 요청을 중지했습니다. 새 대상을 명시해 주세요.')
 const names=(g+" "+g.toLowerCase().replace(/검색/g,' search ').replace(/청구/g,' billing ')).toLowerCase().split(/[^가-힣a-z0-9_-]+/)
 const words=g.toLowerCase().split(/[^가-힣a-z0-9_-]+/).map(s=>s.replace(/(?:에서|으로|부터|까지|은|는|을|를|에|로)$/,''))
 names.push(...words)
 const mentioned=recent.filter(r=>names.includes(r.slug.toLowerCase())||g.includes(r.slug+' 쪽')).map(r=>r.slug)
 if(mentioned.some(id=>id!==current))return hold('선택된 작업과 요청 대상이 다릅니다. 작업을 다시 선택하세요.',mentioned)
 if(/그쪽|아까|방금|이전 작업|앞에서/.test(g))return hold('앞서 말한 작업을 다시 지정하세요.',recent.slice(0,6).map(r=>r.slug))
 if(/어제/.test(g))return hold('어제 갱신된 작업 중 어느 작업인가요?',candidates.slice(0,6))
 if(!current)return hold('어떤 작업을 기준으로 할까요?')
 if(/고객|기간|자료|지난|오늘|그거|어느|선택/.test(g))return hold('대상과 사용할 자료를 확인해 주세요.')
 if(!restricted(g)&&/^(?:실행\s*계획|오류\s*수정\s*방안)\s*(?:작성|정리)(?:해줘)?[.!?]*$/.test(g))return {mode:'draft',target:current,question:'',candidates:[],checks:criteria('검토')}
 const status=!/삭제|반영|수정|외부|고쳐|실행|다시|전송|공유|기밀/.test(g)&&/배포\s*(진행\s*)?(현황|상태)(만|을|를)?\s*(알려줘|보여줘|조회)?[?.!]*$/.test(g)
 if(!status&&(restricted(g)||/실행|반영|수정|고쳐|바꿔|진행해|재시작|다시 해/.test(g)))return hold('변경 범위와 허용할 동작을 정해 주세요.')
 const topic=/느린|느려|버벅|굼떠|답답|지연|성능/.test(g)?'성능':/이상한|안\s*돼|먹통|터졌|에러|오류/.test(g)?'실패':/어디까지|상태|현황|진척/.test(g)?'진행':''
 if(!status&&!topic&&base.mode!=='act')return hold('무엇을 확인하면 완료인가요?')
 return {mode:'draft',target:current,question:'',candidates:[] as string[],checks:criteria(topic||g)}
}
