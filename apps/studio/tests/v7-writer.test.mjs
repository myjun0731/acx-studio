import test from 'node:test'
import assert from 'node:assert/strict'
import {Worker} from 'node:worker_threads'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import ledger from '../../../plugins/sdlc/runner/lib/ledger.cjs'
test('two ledger writers share sequence across tasks',async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'writer7-'))
 try{
  execFileSync('git',['init','-q'],{cwd:root})
  const lib=fileURLToPath(new URL('../../../plugins/sdlc/runner/lib/ledger.cjs',import.meta.url))
  await Promise.all(['a','b'].map(slug=>new Promise((resolve,reject)=>{
   const worker=new Worker("const {lib,root,slug}=require('node:worker_threads').workerData;for(let i=0;i<6;i++)require(lib).append(root,{slug})",{eval:true,workerData:{root,slug,lib}})
   worker.on('error',reject).on('exit',resolve)
  })))
  const rows=ledger.rows(root)
  assert.equal(rows.length,12)
  rows.slice(1).forEach((r,i)=>{assert.equal(r.seq,i+2);assert.equal(r.prev,rows[i].hash)})
 }finally{rmSync(root,{recursive:true,force:true})}
})
