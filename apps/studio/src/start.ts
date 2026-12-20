const key=location.hash.slice(1)
history.replaceState(null,'','/')
if(/^[a-f0-9]{64}$/.test(key)) await fetch('/session',{method:'POST',headers:{'X-Token':key}})
else if(key) history.replaceState(null,'','/#'+key)
await import('./web/main.tsx')
export {}
