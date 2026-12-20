import {useEffect,useState} from 'react'
type Group={step:string,adapter:string,calls:number,inputTokens:number,outputTokens:number,knownUSD:number,unknownCost:number,unknownTokens:number,elapsedMs:number}
type Report={slug:string,usage:{profile:Group[]|null,skills:{unreported:number,skills:{skill:string,uses:number,successes:number}[]}}}
function Statistics({report}:{report:Report}){
 const groups=report.usage.profile
 return <article style={{flex:'1 1 360px',minWidth:0}}>
 <h3>{report.slug}</h3>
 {!groups?.length?<p>{groups?'외부 호출 기록이 없습니다.':'원장 없음 또는 판독 불가'}</p>:groups.map((g,i)=><section className="card" key={i}>
 <strong>{g.step} · {g.adapter}</strong> <span>{g.calls}회</span>
 <progress max={Math.max(...groups.map(row=>row.calls))} value={g.calls} style={{display:'block',width:'100%'}}/>
 <div>입력 {g.inputTokens} / 출력 {g.outputTokens} 토큰 · 미상 {g.unknownTokens}건</div>
 <div>확인 비용 $ {g.knownUSD} · 미상 {g.unknownCost}건</div>
 <div>기록된 호출 시간 합계 {(g.elapsedMs/1000).toFixed(2)}초</div></section>)}
 <h3>보고된 스킬 사용량</h3>
 {report.usage.skills.skills.map(s=><div key={s.skill}>{s.skill} · 성공 {s.successes}/{s.uses}</div>)}
 <span className="muted">스킬 미보고 단계 {report.usage.skills.unreported}</span>
 </article>
}
export default function Profiler({slug}:{slug:string}){
 const [other,select]=useState(''),[list,options]=useState<string[]>([]),[reports,set]=useState<Report[]>([]),[error,fail]=useState(false)
 useEffect(()=>{
  const abort=new AbortController()
  const get=async(path:string)=>{const r=await fetch('/v1/runs'+path,{signal:abort.signal});if(!r.ok)throw Error();return r.json()}
  set([]);fail(false)
  void Promise.all([get(''),...Array.from(new Set([slug,other].filter(Boolean))).map(id=>get('/'+encodeURIComponent(id)+'/inspect'))]).then(([runs,...rest])=>{options(runs.runs.map((r:Report)=>r.slug));set(rest)}).catch(()=>{if(!abort.signal.aborted)fail(true)})
  return ()=>abort.abort()
 },[slug,other])
 return <><h3>비용과 성능</h3><label>비교할 작업 <select value={other} onChange={e=>select(e.target.value)}><option value="">현재 작업만</option>{list.filter(x=>x!==slug).map(x=><option key={x}>{x}</option>)}</select></label>
 <p className="muted">병렬 호출의 시간 합계는 전체 경과 시간과 다릅니다. 원장에 기록되지 않은 비용은 추정하지 않습니다.</p>
 {error&&<p>선택한 작업의 이력을 읽을 수 없습니다.</p>}
 <div style={{display:'flex',flexWrap:'wrap',gap:16}}>{reports.map(r=><Statistics report={r} key={r.slug}/>)}</div></>
}
