// Advisory snapshot. Never grants approval or changes Runner state.
export function evidence(st:any,trace:any,reviews:any[]){
 const issues:string[]=[]
 const rows:{id:string;tests:number;linked:boolean}[]=[]
 const ids=new Set<string>()
 if(!trace?.gate||trace.gate.baseRef!==st.baseRef||trace.gate.status!=='pass'||
  !Array.isArray(trace.gate.problems)||trace.gate.problems.length)issues.push('시험 게이트 또는 기준 커밋 확인 필요')
 if(!Array.isArray(trace?.requirements)||!trace.requirements.length)issues.push('요구사항 누락')
 else for(const req of trace.requirements){
  if(!Array.isArray(req?.acceptance)||!req.acceptance.length){issues.push('완료 조건 누락');continue}
  for(const ac of req.acceptance){
   const id=typeof ac?.id==='string'&&/^AC-\d{3,}-\d+$/.test(ac.id)?ac.id:'—'
   const tests=Array.isArray(ac?.tests)?ac.tests:[]
   const linked=id!=='—'&&!ids.has(id)&&ac.status==='met'&&tests.length>0&&new Set(tests).size===tests.length&&
    Array.isArray(ac.results)&&ac.results.length===tests.length&&tests.every((tc:unknown)=>
     typeof tc==='string'&&tc.length>0&&ac.results.some((r:any)=>r?.tc===tc&&r.head==='pass'&&
      (r.kind==='preserve'?r.base==='pass':r.base==='fail')))
   ids.add(id)
   rows.push({id,tests:tests.length,linked})
  }
 }
 if(rows.some(r=>!r.linked))issues.push('미검증 또는 수동 확인 조건 존재')
 const review=reviews.at(-1)
 if(review?.status!=='ledger-confirmed'||review.verdict!=='pass'||review.session!==0||
   !['Claude Code','Codex'].every(x=>[review.host,review.peer].includes(x)))issues.push('독립 검토 또는 의견 일치 확인 필요')
 const test=st.history.findLastIndex((h:any)=>h.step==='test')
 const lastReview=st.history.findLastIndex((h:any)=>h.review)
 if(test<0||st.history[test].gate!=='pass'||lastReview<=test||st.history.slice(test+1).some((h:any)=>h.step==='implement'))issues.push('최신 시험 뒤 재검토 필요')
 if(st.stage!=='done')issues.push('실행 단계 미완료')
 return {issues,rows}
}
