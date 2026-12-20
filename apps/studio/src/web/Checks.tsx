import {useState} from 'react'
type Result={host:string,checkedAt:string,servers:{name:string,status:string}[],error?:string}
export default function Checks(){
 const [running,set]=useState(false),[rows,update]=useState<Result[]>([]),[error,fail]=useState('')
 async function check(){
  set(true);fail('')
  try{
   const res=await fetch('/v1/diagnostics',{method:'POST',headers:{'X-Check':'hosts'}})
   if(!res.ok)throw Error()
   update(await res.json())
  }catch{fail('진단이 비활성 상태이거나 검사 중입니다. 실행 시 --diagnostics 옵션을 확인하세요.')}
  finally{set(false)}
 }
 return <><p>사용자 홈에서 Claude Code의 승인된 MCP 서버 전체 연결과 Codex 등록 상태를 확인합니다. 서버 프로세스가 시작될 수 있습니다. 개별 도구는 호출하지 않습니다.</p>
 <button disabled={running} onClick={check}>{running?'검사 중…':'두 호스트 일괄 검사'}</button>{error}
 <details><summary>선택 검사 · 공개 도구 응답</summary>
 <p>Studio 폴더의 터미널에서 아래 명령을 실행하면 Windows Codex의 node_repl 산술 응답과 Claude Code의 일회성 Microsoft Learn 검색(TypeScript)을 확인합니다. Claude 모델 사용료가 발생할 수 있습니다. 기존 Claude 프로젝트 서버는 사용하지 않습니다.</p>
 <pre>node src/probes.ts --verify-public</pre>
 <p>verified가 true인 항목만 해당 시각의 고정 검사에 통과했습니다. 다른 서버나 도구의 가용성은 별도로 확인해야 합니다.</p></details>
 {rows.map(r=><section key={r.host}><h3>{r.host} · {r.checkedAt}</h3>{r.error||(!r.servers.length?'확인된 서버 없음':'')}{r.servers.map((s,i)=><div className="kv" key={i}><strong>{s.name}</strong><span>{s.status}</span></div>)}</section>)}</>
}
