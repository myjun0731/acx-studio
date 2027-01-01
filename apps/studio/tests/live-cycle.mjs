// Public synthetic requirement only. Model output is data, never executable code.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {spawnSync} from 'node:child_process'
import os from 'node:os'
if (process.argv[2] !== '--live') throw Error('Pass --live to use both CLI subscriptions')
const adapters=createRequire(import.meta.url)('../../../plugins/sdlc/runner/api.cjs').adapters
const sessions=new Set()
const number={type:'integer'}, string={type:'string'}
function call(host,stage,task,properties){
 const schema={type:'object',additionalProperties:false,properties,required:Object.keys(properties)}
 const prompt='위키 제외. Public synthetic task. No tools. Return requested JSON only. '+task
 const result=adapters.call(host+'-cli',{root:os.tmpdir(),limit:1,schema,prompt},(bin,args,opts)=>{
  const env={...process.env}
  if(host==='codex'){
   delete env.CODEX_WINDOWS_REGISTERED_CORE
   args.splice(args.indexOf('exec')+1,0,'--ignore-user-config','--ignore-rules','-c','approvals_reviewer="auto_review"','-c','features.shell_tool=false','-c','features.multi_agent=false','-c','web_search="disabled"')
  }
  return spawnSync(bin,args,{...opts,env,timeout:120000})
 })
 assert.ok(result.ok,host+' '+stage+' '+result.failure)
 assert.ok(result.session&&!sessions.has(result.session))
 sessions.add(result.session)
 console.log(host,stage,'OK')
 return result.content
}
const request='Count a failure at the fifth login attempt and above. Return the smallest failing integer in threshold.'
const a=call('codex','analysis',request,{threshold:number})
assert.equal(a.threshold,5)
const plan=call('claude','design','Provide the three adjacent test inputs just below, at, and just above this inclusive threshold: '+a.threshold,{low:number,boundary:number,high:number})
assert.deepEqual([plan.low,plan.boundary,plan.high],[4,5,6])
const rule=call('codex','implement',request+' Encode the comparison operator as >= or > for attempts on the left.',{threshold:number,operator:string})
assert.equal(rule.operator,'>=')
assert.equal(rule.threshold,5)
const run=x=>x>=rule.threshold
assert.deepEqual([plan.low,plan.boundary,plan.high].map(run),[false,true,true])
const report=call('claude','review and report',request+' Check this implementation and report the threshold, whether it is correct and the number of failing inputs in [4,5,6]. '+JSON.stringify(rule),{threshold:number,correct:{type:'boolean'},failures:number})
assert.deepEqual(report,{threshold:5,correct:true,failures:2})
console.log('PASS',sessions.size,'independent sessions')
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
// Compile only the validated numeric rule into a disposable Git project.
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'studio-cycle-'))
const root=path.join(temp,'demo')
const slug='limit', dir=path.join(root,'.sdlc',slug)
const runner=path.resolve(import.meta.dirname,'../../../plugins/sdlc/runner/acx.cjs')
function cli(code,...args){
 const p=spawnSync(process.execPath,[runner,...args,'--json'],{cwd:args[0]==='demo'?temp:root,encoding:'utf8',timeout:120000})
 assert.equal(p.status,code,p.stderr)
 return JSON.parse(p.stdout)
}
function advance(stage,result){
 const h=cli(3,'run',slug)
 assert.equal(h.next.call,stage)
 fs.writeFileSync(path.join(root,h.result),JSON.stringify({status:'ok',artifacts:[],signals:{},degraded:[],error:null,...result}))
 return cli(0,'resume',slug)
}
try{
 cli(0,'demo','--dir',root)
 cli(0,'state','init',slug,'--request',request,'--host','codex')
 fs.writeFileSync(path.join(dir,'01-analysis.md'),'# Analysis\n## 3. Requirements\n- REQ-001: login limits\n  - AC-001-1: reject at '+a.threshold+' attempts\n## 8. Preservation conditions\n- KEEP-1: retain existing slug tests\n')
 cli(0,'state','approve',slug,'--stage','analysis')
 fs.writeFileSync(path.join(dir,'02-design.md'),'# Boundary tests\n'+JSON.stringify(plan))
 fs.writeFileSync(path.join(dir,'02-tasks.json'),JSON.stringify({testCmd:'npm test',tasks:[{id:'TASK-1',title:'limit',files:['src/slug.js'],acceptance:['AC-001-1'],kind:'edit',executor:'workflow'}]}))
 cli(0,'state','approve',slug,'--stage','design')
 const testFile='test/limit.test.js'
 const runTests=()=>execFileSync(process.execPath,['--test'],{cwd:root,encoding:'utf8'})
 runTests()
 fs.appendFileSync(path.join(root,'src/slug.js'),'\nmodule.exports.blocked = attempts => attempts >= '+rule.threshold+'\n')
 assert.equal(advance('implement',{phase:'implementation',buildOk:true,failed:[],baseline:{ok:true,failures:[],failedCount:0}}).transition,'implement.ok')
 fs.writeFileSync(path.join(root,testFile),"const test=require('node:test'), assert=require('node:assert/strict')\ntest('TC-01 inclusive threshold',()=>assert.deepEqual(["+[plan.low,plan.boundary,plan.high].join(',')+"].map(require('../src/slug.js').blocked),[false,true,true]))\n")
 runTests()
 const tested=advance('test',{phase:'test',mode:'full',passed:true,planFailed:false,writeFailed:false,testFiles:[testFile],testPlan:{units:[{id:'TC-01',ac:['AC-001-1'],testFile}]}})
 assert.equal(tested.gate.status,'pass',JSON.stringify(tested.gate.problems))
 const reviewed=advance('review',{phase:'review',unresolvedHigh:report.correct?0:1,testsPass:true})
 assert.equal(reviewed.next.args.outcome.status,'completed')
 fs.writeFileSync(path.join(dir,'REPORT.md'),'# Review\n'+JSON.stringify(report))
 assert.equal(advance('report',{phase:'report',written:true,path:'.sdlc/limit/REPORT.md'}).next.call,'end')
 assert.equal(cli(0,'run',slug).done,true)
 console.log('PASS real Git fixture: review, gate, trace and report')
}finally{fs.rmSync(temp,{recursive:true,force:true,maxRetries:5})}
