import { useCallback, useEffect, useState, type FormEvent } from 'react'
import './Team.css'

type Role = 'owner' | 'viewer' | 'operator' | 'reviewer' | string
type Member = { id: string; name: string; role: Role }
type TeamEvent = { at: string; name: string; action: string; status: string }
type TeamData = { role: Role; name: string; members: Member[]; events: TeamEvent[] }

const INVITE_ROLES = ['viewer', 'operator', 'reviewer'] as const
const ROLE_LABEL: Record<string, string> = { owner: '소유자', viewer: '보기', operator: '운영', reviewer: '검토' }
const roleLabel = (r: Role) => ROLE_LABEL[r] ?? r
const CONTROL = { 'X-Studio': 'control', 'Content-Type': 'application/json', Accept: 'application/json' }

function fmt(at: string) {
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? at : d.toLocaleString('ko-KR', { hour12: false })
}

export default function Team() {
  const [data, setData] = useState<TeamData | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [inviteOrigin,setInviteOrigin]=useState(location.origin)
  const [ticket, setTicket] = useState('')
  const [showLink, setShowLink] = useState(false)
  const [copied, setCopied] = useState(false)

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/v1/team', { signal, cache: 'no-store', headers: { Accept: 'application/json' } })
      if (!res.ok) throw new Error(`팀 정보를 불러오지 못했습니다 (${res.status})`)
      setData((await res.json()) as TeamData)
      setError('')
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message || '팀 정보를 불러오지 못했습니다')
    }
  }, [])

  useEffect(() => {
    const ac = new AbortController()
    void load(ac.signal)
    const timer=setInterval(()=>{if(!document.hidden) void load(ac.signal)},10000)
    return () => {clearInterval(timer);ac.abort()}
  }, [load])

  const isOwner = data?.role === 'owner'

  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const el = e.currentTarget
    const form = new FormData(el)
    const name = String(form.get('name') ?? '').trim()
    const role = String(form.get('role') ?? '')
    if (!name || !(INVITE_ROLES as readonly string[]).includes(role)) {
      setError('이름과 역할을 확인하세요')
      return
    }
    setBusy(true)
    try {
      const res = await fetch('/v1/team', { method: 'POST', headers: CONTROL, body: JSON.stringify({ name, role }) })
      if (!res.ok) throw new Error(`초대를 만들지 못했습니다 (${res.status})`)
      const body = (await res.json()) as { ticket?: string; origin?: string }
      if (!body.ticket) throw new Error('초대 티켓이 없습니다')
      setInviteOrigin(body.origin??location.origin)
      setTicket(body.ticket)
      setShowLink(false)
      setCopied(false)
      el.reset()
      await load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function grant(m:Member,role:string){
    if(!window.confirm(m.name+' · 현재 프로젝트 권한을 '+roleLabel(role as Member['role'])+'(으)로 변경할까요?'))return
    setBusy(true)
    try{
      const res=await fetch('/v1/team',{method:'PATCH',headers:CONTROL,body:JSON.stringify({id:m.id,role})})
      if(!res.ok)throw Error('역할 변경 실패')
      await load()
    }catch(err){setError((err as Error).message)}
    finally{setBusy(false)}
  }

  async function revoke(m: Member) {
    if (!window.confirm(`${m.name}(${roleLabel(m.role)}) 권한을 회수할까요?`)) return
    setBusy(true)
    try {
      const res = await fetch('/v1/team', { method: 'DELETE', headers: CONTROL, body: JSON.stringify({ id: m.id }) })
      if (!res.ok) throw new Error(`회수하지 못했습니다 (${res.status})`)
      await load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const link = ticket ? `${inviteOrigin}/#${ticket}` : ''

  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  function dismiss() {
    setTicket('')
    setShowLink(false)
    setCopied(false)
  }

  return (
    <section className="team" aria-labelledby="team-title">
      <details className="team-box">
        <summary>
          <h2 id="team-title">팀</h2>
          {data && <span className="team-me">{data.name} · {roleLabel(data.role)}</span>}
        </summary>
        {error && <p className="team-error" role="alert">{error}</p>}
        {!data && !error && <p className="team-muted" aria-live="polite">불러오는 중…</p>}

        {data && (
          <>
            <details className="team-box">
              <summary>역할 <span className="team-count">{data.members.length}</span></summary>
              {data.members.length === 0 ? (
                <p className="team-muted">구성원이 없습니다.</p>
              ) : (
                <ul className="team-list">
                  {data.members.map(m => (
                    <li key={m.id}>
                      <span className="team-name">{m.name}</span>
                      {isOwner&&m.role!=='owner'&&<select disabled={busy} value={m.role} aria-label={m.name+' 프로젝트 역할'} onChange={e=>void grant(m,e.target.value)}>
                        {INVITE_ROLES.map(r=><option key={r} value={r}>{roleLabel(r)}</option>)}
                      </select>}
                      <span className={`team-role team-role-${m.role}`}>{roleLabel(m.role)}</span>
                      {isOwner && m.role !== 'owner' && (
                        <button type="button" disabled={busy} onClick={() => void revoke(m)} aria-label={`${m.name} 권한 회수`}>
                          회수
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {isOwner && (
                <form className="team-invite" onSubmit={e => void invite(e)}>
                  <label>
                    이름
                    <input name="name" required maxLength={32} autoComplete="off" />
                  </label>
                  <label>
                    역할
                    <select name="role" defaultValue="viewer">
                      {INVITE_ROLES.map(r => <option key={r} value={r}>{roleLabel(r)}</option>)}
                    </select>
                  </label>
                  <button type="submit" disabled={busy}>초대</button>
                </form>
              )}

              {isOwner && ticket && (
                <div className="team-ticket" role="status">
                  <p>일회용 초대가 만들어졌습니다. 한 번 사용하면 만료됩니다.</p>
                  <p className="team-warn">
                    같은 PC에서 확인할 때는 브라우저 프로필을 분리하세요. 이미 연결한 프로필에서는 초대를 사용할 수 없습니다.
                  </p>
                  {showLink ? (
                    <div className="team-link">
                      <input readOnly value={link} aria-label="초대 링크" onFocus={e => e.currentTarget.select()} />
                      <button type="button" onClick={() => void copy()}>{copied ? '복사됨' : '복사'}</button>
                    </div>
                  ) : (
                    <button type="button" onClick={() => setShowLink(true)}>초대 링크 보기</button>
                  )}
                  <button type="button" className="team-plain" onClick={dismiss}>닫기</button>
                </div>
              )}
            </details>

            <details className="team-box">
              <summary>이벤트 <span className="team-count">{data.events.length}</span></summary>
              {data.events.length === 0 ? (
                <p className="team-muted">기록이 없습니다.</p>
              ) : (
                <ol className="team-list team-events">
                  {data.events.map((ev, i) => (
                    <li key={`${ev.at}-${i}`}>
                      <time dateTime={ev.at}>{fmt(ev.at)}</time>
                      <span className="team-name">{ev.name}</span>
                      <span>{ev.action}</span>
                      <span className={`team-status team-status-${ev.status}`}>{ev.status}</span>
                    </li>
                  ))}
                </ol>
              )}
            </details>
          </>
        )}
      </details>
    </section>
  )
}
