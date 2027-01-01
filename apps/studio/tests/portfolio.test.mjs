import {registered,query} from '../src/portfolio.ts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
test('explicit roots have separate identities, no request data, broken root isolated',async t=>{
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'acx-projects-')))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}))
 const roots=['one','two','offline'].map(id=>path.join(dir,id,'project'))
 for(const root of roots.slice(0,2)){
  const file=path.join(root,'.sdlc','same')
  fs.mkdirSync(file,{recursive:true})
  fs.writeFileSync(path.join(file,'state.json'),JSON.stringify({request:'secret',history:[],stage:'analysis'}))
 }
 const values=await Promise.all(registered(JSON.stringify(roots)).map(query))
 assert.equal(values[0].total,1)
 assert.notEqual(values[0].id,values[1].id)
 assert.equal(values[2],null)
 assert.ok(!JSON.stringify(values).includes('secret'))
 assert.throws(()=>registered('["../private"]'))
})
