const key=location.hash.slice(1)
history.replaceState(null,'','/')
if(/^[a-f0-9]{64}$/.test(key)) {
 const session=await fetch('/session',{method:'POST',headers:{'X-Token':key}})
 if(session.ok){
  const {initialSlug}=await session.json()
  if(initialSlug) history.replaceState(null,'','/#/'+encodeURIComponent(initialSlug)+'/overview')
 }
}
else if(key) history.replaceState(null,'','/#'+key)
await import('./web/main.tsx')
export {}
