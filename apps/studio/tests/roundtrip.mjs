// Pass an extracted v3 checkout. Only temporary data is opened for writing.
import {control} from '../src/control.ts'
import {pathToFileURL} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const previous = await import(pathToFileURL(path.resolve(process.argv[2],'apps/studio/src/control.ts')).href)
const fourth=process.argv[3]?await import(pathToFileURL(path.resolve(process.argv[3],'apps/studio/src/control.ts')).href):null
const fifth=process.argv[4]?await import(pathToFileURL(path.resolve(process.argv[4],'apps/studio/src/control.ts')).href):null
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'studio-compat-')))
try {
  execFileSync('git',['init','-q',root])
  execFileSync('git',['-C',root,'-c','user.name=Test','-c','user.email=test@example.invalid','commit','-q','--allow-empty','-m','initial'])
  const file = path.join(root,'store','studio.sqlite')
  const ids = []
  const files = new Map()
  for (const open of fifth?[previous.control,fourth.control,fifth.control,control,fifth.control,fourth.control]:fourth?[previous.control,fourth.control,control,fourth.control]:[previous.control,control,previous.control,control]){
    if(fs.existsSync(file)) {
      const check = new DatabaseSync(file,{readOnly:true})
      try { assert.deepEqual(check.prepare('SELECT id FROM receipts WHERE status=? ORDER BY rowid').all('done').map(r=>r.id),ids) }
      finally { check.close() }
      fs.copyFileSync(file,file+'.'+ids.length)
    }
    const app = open(root,true,path.dirname(file))
    try {
      for(const [p,data] of files) assert.equal(fs.readFileSync(p,'utf8'),data)
      const slug = 'work-'+ids.length
      app.create(slug,'Compatibility check')
      const p = path.join(root,'.sdlc',slug,'state.json')
      const state = fs.readFileSync(p,'utf8')
      files.set(p,state)
      for(const [name,text] of files){
        const task = path.basename(path.dirname(name))
        const operationId=randomUUID()
        const docs={state:text,analysis:'example'}
        await app.apply(task,{action:'checkpoint',operationId,token:app.view(task,docs).token},()=>docs)
        ids.push(operationId)
        assert.equal(app.versions(task)[0].analysis,'example')
      }
    } finally { app.close() }
  }
  console.log(fifth?'PASS 3→4→5→6→5→4':fourth?'PASS 3→4→6→4':'PASS alternating versions',files.size,'tasks',ids.length,'receipts')
} finally { fs.rmSync(root,{recursive:true,force:true,maxRetries:5}) }
