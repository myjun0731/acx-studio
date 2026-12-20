const key=location.hash.slice(1)
let mount=true
history.replaceState(null,'','/')
if(/^[a-f0-9]{64}$/.test(key)) {
 const session=await fetch('/session',{method:'POST',headers:{'X-Token':key}})
 if(session.ok){
  const {initialSlug}=await session.json()
  if(initialSlug) history.replaceState(null,'','/#/'+encodeURIComponent(initialSlug)+'/overview')
 } else {
  mount=false
  document.body.textContent=session.status===409?'이미 연결된 세션입니다. 초대 링크는 별도 브라우저 프로필에서 열어 주세요.':'링크가 만료되었거나 잘못되었습니다. 새 링크로 열어 주세요.'
 }
}
else if(key) history.replaceState(null,'','/#'+key)
if(mount)await import('./web/main.tsx')
export {}
