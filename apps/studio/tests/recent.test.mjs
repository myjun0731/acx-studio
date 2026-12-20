import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {launch} from '../launch.mjs'

test('recent recovery validates backup and respects forget/clear',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'acx-recent-'))
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
 const file=path.join(base,'recent.json'), backup=path.join(base,'recent.backup.json')
 const run=(...args)=>launch(args,{base})
 await assert.rejects(run('restore-recent'))
 fs.writeFileSync(file,JSON.stringify([base,os.tmpdir()]))
 await run('forget','1')
 fs.writeFileSync(file,'{')
 await assert.rejects(run('list'))
 assert.deepEqual(await run('restore-recent'),{restored:1})
 assert.deepEqual(JSON.parse(fs.readFileSync(file)),[os.tmpdir()])
 fs.writeFileSync(backup,'["relative"]')
 await assert.rejects(run('restore-recent'))
 await run('clear')
 assert.deepEqual(await run('restore-recent'),{restored:0})
})
