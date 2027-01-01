import fs from 'node:fs'
import os from 'node:os'
import {profile} from './src/profile.ts'
import path from 'node:path'
import {fork,spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'

const file = fileURLToPath(import.meta.url)
const dir = import.meta.dirname
const stateDir = () => path.join(os.homedir(),'.config','acx-studio','launcher')
const exists = fs.existsSync

export function project(start, explicit=false) {
  let root=fs.realpathSync(start)
  if(!fs.statSync(root).isDirectory()) throw Error('프로젝트 디렉터리가 필요합니다.')
  for(;;) {
    if(['.git','.sdlc'].some(name=>exists(path.join(root,name)))) return root
    if(explicit) return root
    const parent=path.dirname(root)
    if(parent===root) throw Error('프로젝트를 찾지 못했습니다. --project 경로를 지정하세요.')
    root=parent
  }
}

function list(base,name='recent.json') {
  const f=path.join(base,name)
  if(!exists(f)) return []
  const st=fs.lstatSync(f)
  if(!st.isFile()||st.nlink!==1||st.size>1048576)throw Error('최근 목록 파일 오류')
  const paths=JSON.parse(fs.readFileSync(f,'utf8'))
  if(!Array.isArray(paths)||!paths.every(p=>typeof p==='string'&&path.isAbsolute(p))) throw Error('최근 목록 형식 오류')
  return paths
}
function save(base,paths) {
  for(const name of ['recent.backup.json','recent.json']){
  const tmp=path.join(base,randomUUID()+'.tmp')
  fs.writeFileSync(tmp,JSON.stringify(paths.slice(0,10)),{flag:'wx',mode:0o600})
  fs.renameSync(tmp,path.join(base,name))
  }
}

export async function openBrowser(url) {
  if(!/^http:\/\/127\.0\.0\.1:\d+\/#(?:[a-f0-9]{64})$/.test(url)) throw Error('잘못된 시작 주소')
  const [command,...args]=process.platform==='win32'
    ? [path.join(process.env.SystemRoot,'System32','rundll32.exe'),'url.dll,FileProtocolHandler',url]
    : process.platform==='darwin'?['/usr/bin/open',url]:['xdg-open',url]
  const opener=spawn(command,args,{stdio:'ignore',windowsHide:true})
  const [code]=await once(opener,'exit')
  if(code!==0) throw Error('브라우저 실행 실패')
}

async function worker() {
  const [{root,control,task,base,id,editor,devTools,analysis}]=await once(process,'message')
  const {studio}=await import('./src/server.ts')
  const {server,ticket,busy}=studio(root,false,control,undefined,task?.slug,editor,devTools,undefined,analysis===true)
  const marker=path.join(base,id+'.run')
  let last=Date.now(),connected=0
  server.on('request',(req,res)=>{
    last=Date.now()
    if(req.url?.split('?')[0]==='/v1/events'&&res.getHeader('content-type')==='text/event-stream'){
      connected++
      if(process.connected) process.send({authenticated:true},()=>{})
      res.once('close',()=>{connected--;last=Date.now()})
    }
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const port=server.address().port
  fs.writeFileSync(marker,JSON.stringify({root,port,control,editor,devTools}),{flag:'wx',mode:0o600})
  process.on('exit',()=>{try{fs.unlinkSync(marker)}catch{}})
  let run
  if(task) {
    const {default:state}=await import('../../plugins/sdlc/runner/lib/state.cjs')
    const result=state.init(root,task.slug,{request:task.request,host:task.host})
    run={slug:task.slug,stage:result.state.stage,resumed:result.resumed,warnings:result.warnings}
  }
  process.send({url:'http://127.0.0.1:'+port+'/#'+ticket,run,port})
  setInterval(()=>{
    if(!exists(marker)||(!connected&&Date.now()-last>15*60*1000)){
      if(busy())return
      server.close()
      process.exit(0)
    }
  },1000)
}

export async function launch(argv,{base=stateDir(),open=openBrowser,cwd=process.cwd()}={}) {
  if(argv.includes('--help')) return [
    'open --profile=view|assistant|analysis|development|delegated',
    'open [--project PATH | --recent N] [--task SLUG --request TEXT --host codex|claude] [--control [--editor [--dev-tools]]]',
    'list | restore-recent | forget N | clear | running | stop ID',
    'Recent numbers start at 1. Browser is read-only unless --control is requested.',
    '--dev-tools adds owner-only Git status/diff, test and TypeScript diagnostics with fixed commands.'
  ]
  const mode=profile(argv)
  if(mode)argv=argv.filter(a=>!a.startsWith('--profile='))
  const {values:v,positionals}=parseArgs({args:argv,allowPositionals:true,options:{
    project:{type:'string'},host:{type:'string'},recent:{type:'string'},
    task:{type:'string'},request:{type:'string'},control:{type:'boolean'},editor:{type:'boolean'},'dev-tools':{type:'boolean'}
  }})
  if(mode){
   v.control=mode.control
   v.editor=mode.editor
   v['dev-tools']=mode.editor
  }
  const devTools=!!v['dev-tools']
  if(devTools&&!(v.editor&&v.control)) throw Error('개발 도구는 신뢰하는 프로젝트에서 --control --editor --dev-tools 옵션을 함께 사용하세요.')
  const [action='open',arg]=positionals
  if(!['open','list','restore-recent','forget','clear','stop','running'].includes(action) ||
    positionals.length>(['forget','stop'].includes(action)?2:1)) throw Error('명령 형식 오류')
  fs.mkdirSync(base,{recursive:true,mode:0o700})
  if(action==='running') return fs.readdirSync(base).filter(n=>n.endsWith('.run')).map(n=>({
    id:n.slice(0,-4),...JSON.parse(fs.readFileSync(path.join(base,n),'utf8'))
  }))
  if(action==='stop') {
    if(!/^[a-f0-9-]{36}$/.test(arg||'')) throw Error('서버 ID가 필요합니다.')
    fs.unlinkSync(path.join(base,arg+'.run'))
    return {stopping:arg}
  }
  if(action==='restore-recent'){
    if(!exists(path.join(base,'recent.backup.json')))throw Error('복구할 백업이 없습니다.')
    const backup=list(base,'recent.backup.json')
    save(base,backup)
    return {restored:backup.length}
  }
  if(action==='clear') {save(base,[]);return {cleared:true}}
  const recent=list(base)
  if(action==='list') return recent.map((root,i)=>({index:i+1,root,available:exists(root)}))
  const index=action==='forget'?arg:v.recent
  if(action==='forget'||index!==undefined){
    if(!/^[1-9]\d*$/.test(index||'')||!recent[Number(index)-1]||v.project!==undefined) throw Error('최근 프로젝트 번호 오류')
    if(action==='forget'){
      const [removed]=recent.splice(Number(index)-1,1)
      save(base,recent)
      return {removed}
    }
  }
  const target=v.project??recent[Number(index)-1]
  if(target==='') throw Error('프로젝트 경로 오류')
  const root=project(target?path.resolve(cwd,target):cwd,!!target)
  if(!exists(path.join(dir,'dist/index.html'))) throw Error('Studio 빌드가 없습니다. 배포 ZIP을 지정하거나 apps/studio에서 npm ci --ignore-scripts 후 npm run build를 실행하세요.')
  let task
  if(v.task!==undefined||v.request!==undefined) {
    if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(v.task||'')||!v.request?.trim()||v.request.length>4000||!['codex','claude'].includes(v.host))
      throw Error('작업 ID, 요청 내용과 호스트가 필요합니다.')
    task={slug:v.task,request:v.request.trim(),host:v.host}
  }
  if(v.editor&&!v.control) throw Error('편집은 신뢰하는 프로젝트에서 --control --editor 옵션을 함께 사용하세요.')
  if(task||v.control){
    if(!exists(path.join(root,'.git'))) throw Error('작업 생성 및 제어에는 Git 프로젝트가 필요합니다.')
    const runs=path.join(root,'.sdlc')
    for(const p of task?[runs,path.join(runs,task.slug)]:[runs]){
      if(exists(p)&&fs.lstatSync(p).isSymbolicLink()) throw Error('작업 경로 링크를 확인하세요.')
    }
  }
  const id=randomUUID()
  const child=fork(file,['--worker'],{cwd:dir,env:mode?{...process.env,ACX_ASSISTANT:mode.assistant?'1':'0',ACX_BACKGROUND_REVIEW:'0',ACX_TRUSTED_INTEGRATION:'0'}:process.env,detached:true,windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[]})
  let ready
  try{
    ready=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('서버 시작 시간 초과')),20000)
      child.once('error',reject)
      child.once('exit',()=>{clearTimeout(timer);reject(Error('서버 시작 실패'))})
      child.once('message',msg=>{clearTimeout(timer);msg.error?reject(Error(msg.error)):resolve(msg)})
      child.send({id,base,root,analysis:mode?.analysis,control:!!v.control,editor:!!v.editor,devTools,task})
    })
    let authenticated=false
    child.on('message',msg=>{if(msg.authenticated) authenticated=true})
    await open(ready.url)
    for(let i=0;i<100&&!authenticated;i++) await new Promise(resolve=>setTimeout(resolve,100))
    ready.browserConnected=authenticated
  }catch(e){
    child.kill()
    fs.rmSync(path.join(base,id+'.run'),{force:true})
    if(ready) throw Error('브라우저를 열 수 없습니다. '+(task?'등록된 작업은 유지됩니다.':''))
    throw e
  }finally{
    if(child.connected)child.disconnect()
    child.unref()
  }
  save(base,[root,...list(base).filter(p=>p!==root)])
  return {id,root,port:ready.port,control:!!v.control,editor:!!v.editor,devTools,browserConnected:ready.browserConnected,run:ready.run}
}
if(process.argv[1]&&path.resolve(process.argv[1])===file) {
  if(process.argv[2]==='--worker'&&process.send){
    worker().catch(e=>process.send({error:e.message},()=>process.exit(1)))
  } else {
    launch(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(e.message);process.exitCode=1})
  }
}
