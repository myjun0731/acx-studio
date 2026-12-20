// Public synthetic requirement only. Model output is data, never executable code.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {spawnSync} from 'node:child_process'
import os from 'node:os'
if (process.argv[2] !== '--live') throw Error('Pass --live to use both CLI subscriptions')
const adapters=createRequire(import.meta.url)('../../../plugins/sdlc/runner/lib/adapters.cjs')
const sessions=new Set()
const number={type:'integer'}, string={type:'string'}
function call(host,stage,task,properties){
 const schema={type:'object',additionalProperties:false,properties,required:Object.keys(properties)}
 const prompt='Public synthetic task. No tools. Return requested JSON only. '+task
 const result=adapters.call(host+'-cli',{root:os.tmpdir(),limit:1,schema,prompt},(bin,args,opts)=>{
  const env={...process.env}
  if(host==='codex'){
   delete env.CODEX_WINDOWS_REGISTERED_CORE
   args.splice(args.indexOf('exec')+1,0,'--ignore-user-config','--ignore-rules','-c','features.shell_tool=false','-c','features.multi_agent=false','-c','web_search="disabled"')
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
