import {studio} from '../src/server.ts'
import {once} from 'node:events'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'
test('analysis-only is explicitly requested, authenticated and cannot edit',async()=>{
 process.env.ACX_ASSISTANT='1'
 process.env.ACX_ANALYSIS_ONLY='1'
 for(const enable of [false,true]){
  const root=mkdtempSync(path.join(tmpdir(),'acx-mode-'))
  const {server,ticket}=studio(root,false,false,path.join(root,'data'),undefined,false,false,undefined,enable)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try{
   const base='http://127.0.0.1:'+server.address().port
   const r=await fetch(base+'/session',{method:'POST',headers:{'X-Token':ticket}})
   const headers={cookie:r.headers.get('set-cookie').split(';')[0]}
   const c=await (await fetch(base+'/v1/capabilities',{headers})).json()
   assert.equal(c.analysis,enable)
   assert.ok(!c.editor&&!c.enabled&&!c.devTools)
   assert.equal((await fetch(base+'/v1/editor',{headers})).status,403)
  }finally{server.closeAllConnections();server.close()}
 }
})
