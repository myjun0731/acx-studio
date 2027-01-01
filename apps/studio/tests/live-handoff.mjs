import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import os from 'node:os'

if(process.argv.length!==3||process.argv[2]!=='--live'){
 console.log('SKIP: --live required for four public synthetic CLI calls')
 process.exit(0)
}
const adapters=createRequire(import.meta.url)('../../../plugins/sdlc/runner/api.cjs').adapters
const sha=s=>createHash('sha256').update(s).digest('hex')
const sessions=new Set()
const rows=[]
const ids={type:'array',items:{type:'string'}}
function call(host,prompt,properties){
 const schema={type:'object',additionalProperties:false,properties,required:Object.keys(properties)}
 const r=adapters.call(host,{root:os.tmpdir(),limit:0.35,schema,prompt:'위키 제외. Synthetic test. Do not use tools or inspect files. Return only the requested JSON. '+prompt},
 (bin,args,opts)=>{
  if(host==='codex-cli')args.splice(args.indexOf('exec')+1,0,'--ignore-user-config','--ignore-rules','-c','approvals_reviewer="auto_review"','-c','features.shell_tool=false','-c','features.multi_agent=false','-c','web_search="disabled"')
  const env={...process.env}
  if(host==='codex-cli')delete env.CODEX_WINDOWS_REGISTERED_CORE
  const result=spawnSync(bin,args,{...opts,env,timeout:120000})
  if(host==='codex-cli'){
   for(const line of (result.stdout||'').trim().split('\n')){
    if(!line.trim())continue
    const event=JSON.parse(line)
    if(event.item)assert.ok(['reasoning','agent_message'].includes(event.item.type),'Unexpected tool event')
   }
  }
  return result
 })
 assert.ok(r.ok,host+' failed: '+r.failure)
 assert.ok(r.session&&!sessions.has(r.session),'Session missing or reused')
 sessions.add(r.session)
 return {content:r.content,sessionHash:sha(r.session),reportedUSD:r.usd??null}
}
for(const [producer,receiver,expected] of [
 ['codex-cli','claude-cli',['AC-4','AC-12']],
 ['claude-cli','codex-cli',['AC-6','AC-31']]
]){
 const input=[expected[1],'REQ-9',expected[0],expected[1]].join(' ')
 const a=call(producer,'Return ids containing only distinct AC IDs in ascending numeric order from: '+input,{ids})
 assert.deepEqual(a.content,{ids:expected})
 const packet=JSON.stringify(a.content)
 const b=call(receiver,'Verify that the packet contains exactly the unique AC IDs in the source sorted by numeric suffix. Return valid, the ids from packet, and sum of their numeric suffixes. Source: '+input+' Packet: '+packet,{ids,valid:{type:'boolean'},sum:{type:'integer'}})
 assert.deepEqual(b.content,{ids:expected,valid:true,sum:expected.reduce((n,x)=>n+Number(x.slice(3)),0)})
 rows.push({producer,receiver,packetHash:sha(packet),sent:a,received:b})
}
console.log(JSON.stringify({scope:'synthetic structured payload, no project files',sessions:sessions.size,rows},null,2))
