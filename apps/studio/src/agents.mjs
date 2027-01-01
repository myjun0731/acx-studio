// Isolated analysis plans. No repository reads, workspace writes or automatic submissions.
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads'
import {spawnSync} from 'node:child_process'
import {createRequire} from 'node:module'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import {orchestrate} from './orchestrate.ts'

if(!isMainThread){
  const {host,prompt,limit}=workerData
  const adapters=createRequire(import.meta.url)('../../../plugins/sdlc/runner/api.cjs').adapters
  const schema={type:'object',properties:{answer:{type:'string'}},required:['answer'],additionalProperties:false}
  const result=adapters.call(host+'-cli',{root:os.tmpdir(),prompt,schema,limit},(bin,args,opts)=>{
    if(host==='codex')args.splice(args.indexOf('exec')+1,0,'--ignore-user-config','--ignore-rules','-c','features.shell_tool=false','-c','features.multi_agent=false','-c','web_search="disabled"')
    const env={...process.env}
    if(host==='codex'&&process.platform==='win32')delete env.CODEX_WINDOWS_REGISTERED_CORE
    return spawnSync(bin,args,{...opts,env,timeout:120000})
  })
  if(!result.ok||typeof result.content?.answer!=='string')throw Error(result.failure||'Invalid output')
  parentPort.postMessage(result.content.answer.slice(0,8000))
}else{
  const [plan,approval]=process.argv.slice(2)
  if(!plan||fs.statSync(plan).size>65536)throw Error('Expected a JSON plan up to 64 KiB')
  const raw=JSON.parse(fs.readFileSync(plan,'utf8'))
  const {unpack}=await import('./agentPolicy.ts')
  if(raw?.schema&&approval!=='--supervised')throw Error('New plans require --supervised')
  if(approval==='--send'&&raw.adaptive)throw Error('Use --supervised for adaptive plans')
  const {tasks,concurrency=2,limit}=unpack(raw)
  if(!Array.isArray(tasks)||!tasks.length||tasks.length>12||!(limit>0&&Number.isFinite(limit))||
    tasks.some(t=>!['codex','claude'].includes(t.host)||typeof t.prompt!=='string'||t.prompt.length>8000))
    throw Error('Expected 1-12 tasks and positive per-call limit')
  const controller=new AbortController()
  if(approval==='--supervised'){
    const {checked,supervise}=await import('./analysisJob.ts')
    const git=spawnSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8',windowsHide:true})
    if(git.status!==0)throw Error('Git project required')
    const root=path.resolve(git.stdout.trimEnd()),slug=process.argv[4]
    if(path.relative(fs.realpathSync.native(root),fs.realpathSync.native(process.cwd())))throw Error('Run at the project root')
    const info=checked(root,slug,raw)
    // Existing versionless automation approved the entire plan, including dependency edges.
    if(process.argv.length>7||process.argv.length===7&&(process.argv[6]!=='--review-each'||process.argv[5]==='--review-each'))throw Error('Unknown approval option')
    const reviewEach=process.argv.slice(5).includes('--review-each')
    const approvalId=process.argv[5]==='--review-each'?undefined:process.argv[5]
    const legacyBatch=!('schema' in raw)&&!process.stdin.isTTY&&!reviewEach
    const ticket=legacyBatch?info.id:'each-'+info.id
    if(!approvalId)console.log(JSON.stringify({...info,id:ticket,transferApproval:legacyBatch?'legacy-plan':'each'},null,2))
    else{
      if(approvalId!==ticket)throw Error('Approval or transfer mode mismatch')
      if(!legacyBatch&&!process.stdin.isTTY&&info.plan.tasks.some(t=>t.dependsOn.length))
       throw Error('Direct confirmation required for dependent transfers')
      if(legacyBatch&&info.plan.tasks.some(t=>t.dependsOn.length))console.error('Legacy plan approval includes all dependency transfers')
      process.once('SIGINT',()=>controller.abort())
      const result=await supervise(root,slug,raw,info.id,controller.signal,undefined,async p=>{
       if(legacyBatch)return !controller.signal.aborted
       if(!process.stdin.isTTY||controller.signal.aborted)return false
       const tty=(await import('node:readline/promises')).createInterface({input:process.stdin,output:process.stderr})
       tty.once('SIGINT',()=>controller.abort())
       try{
        console.error(JSON.stringify(p))
        return await tty.question('선행 결과 공유 승인 (YES) ',{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(180000)])})==='YES'
       }finally{tty.close()}
      })
      console.log(JSON.stringify(result))
      if(result.replayed)process.exitCode=2
      else if(result.waiting)process.exitCode=3
    }
    process.exitCode??=0
  }else{
  process.once('SIGINT',()=>controller.abort())
  const live=approval==='--send'
  if(live&&['OPENAI_API_KEY','ANTHROPIC_API_KEY'].some(k=>process.env[k]))throw Error('Use subscription logins without API keys')
  const result=await orchestrate(tasks,async(task,inputs,signal)=>{
    if(!live)return 'dry run'
    const prompt=JSON.stringify({role:task.role,request:task.prompt,referenceData:inputs instanceof Map?Object.fromEntries(inputs):inputs})
    if(process.env.ACX_STRICT_PUBLIC==='1'){
      const {eligible}=await import('./profile.ts')
      if(!eligible('공개',[{...task,prompt}],process.env.ACX_ANALYSIS_HOSTS??'codex,claude'))throw Error('Restricted host or data')
    }
    if(prompt.length>24000)throw Error('Context limit')
    return new Promise((resolve,reject)=>{
      const worker=new Worker(new URL(import.meta.url),{workerData:{host:task.host,prompt,limit}})
      worker.once('message',resolve)
      worker.once('error',reject)
      worker.once('exit',()=>reject(Error('Worker exited')))
      signal?.addEventListener('abort',()=>{void worker.terminate();reject(Error('Cancelled'))},{once:true})
    })
  },{concurrency,signal:controller.signal})
  if(result.status!=='succeeded')process.exitCode=1
  console.log(JSON.stringify({live,result},(_,v)=>v instanceof Map?Object.fromEntries(v):v,2))
  }
}
