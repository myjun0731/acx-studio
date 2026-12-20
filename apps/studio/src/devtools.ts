import fs from 'node:fs'
import path from 'node:path'
import {spawn,type ChildProcess} from 'node:child_process'
import {createRequire} from 'node:module'
import {privatePath} from './editor.ts'

// Owner-only local developer tools. Every action maps to a fixed command line: the browser
// chooses an action name, never a program, argument, path or environment value.
const {clean}=createRequire(import.meta.url)('../../../plugins/sdlc/runner/lib/dashboard.cjs')
const win=process.platform==='win32'

export const actions=['status','diff','test','diagnostics','help'] as const
export type Action=typeof actions[number]
export type Limits={git:number,test:number,diagnostics:number,output:number}
export const defaults:Limits={git:15000,test:180000,diagnostics:90000,output:262144}
const MAX_STATUS=1000,MAX_DIAG=500,MAX_DIFF_FILES=200,MAX_PATHSPEC=24000
const ENV_KEYS=win
 ?['PATH','PATHEXT','SystemRoot','windir','ComSpec','TEMP','TMP','USERPROFILE','HOMEDRIVE','HOMEPATH','APPDATA','LOCALAPPDATA']
 :['PATH','HOME','TMPDIR','LANG','LC_ALL']
const GIT=['--no-pager','--no-optional-locks','--literal-pathspecs','-c','core.fsmonitor=false','-c','core.untrackedCache=false','-c','color.ui=false']
const unsafeName=/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/

type Plan={label:string,cmd?:string,args?:string[],unavailable?:string}
type Raw={exitCode:number|null,timedOut:boolean,truncated:boolean,ms:number,text:string,failed:boolean}
export type Diagnostic={file:string,line:number,col:number,severity:string,code:string,message:string}
export type Result={action:Action,ok:boolean,command:string,exitCode:number|null,timedOut:boolean,truncated:boolean,ms:number,output:string,
 branch?:string,entries?:{x:string,y:string,path:string}[],files?:string[],diagnostics?:Diagnostic[],hidden?:number,more?:number,
 test?:string|null,checker?:string|null,limits?:Limits}

/** Allow-listed environment for child processes; tokens and other variables are never inherited. */
export function childEnv(){
 const env:Record<string,string>={}
 for(const key of ENV_KEYS){const v=process.env[key];if(typeof v==='string'&&v)env[key]=v}
 return {...env,CI:'1',NO_COLOR:'1',FORCE_COLOR:'0',TERM:'dumb',GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',GIT_PAGER:'cat',PAGER:'cat',PYTHONDONTWRITEBYTECODE:'1'}
}

/** Strip terminal escapes and mask secret-looking values, keeping ordinary lines byte-for-byte. */
export function mask(text:string){
 return text
  .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g,'')
  .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,'[masked]')
  .split(/\r?\n/).map(line=>{
   const plain=line.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'')
   const safe=clean(plain,65536)
   return safe===plain.replace(/\s+/g,' ').trim()?plain:safe
  }).join('\n')
}

function killTree(child:ChildProcess){
 const pid=child.pid
 if(!pid||child.exitCode!==null||child.signalCode!==null)return
 if(win){
  try{spawn(path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/pid',String(pid),'/T','/F'],{windowsHide:true,stdio:'ignore'}).on('error',()=>{child.kill()})}
  catch{child.kill()}
 }else{
  try{process.kill(-pid,'SIGKILL')}catch{try{child.kill('SIGKILL')}catch{}}
 }
}

function regular(root:string,name:string,max=1048576){
 const file=path.join(root,name)
 try{const st=fs.lstatSync(file);return st.isFile()&&st.size<=max?file:null}catch{return null}
}
function npmCli(){
 const dir=path.dirname(process.execPath)
 for(const file of [path.join(dir,'node_modules','npm','bin','npm-cli.js'),path.join(dir,'..','lib','node_modules','npm','bin','npm-cli.js')]){
  try{if(fs.statSync(file).isFile())return fs.realpathSync(file)}catch{}
 }
 return null
}

/** Fixed test command detected from project files: npm test (pre/post scripts skipped) or pytest. */
export function testPlan(root:string):Plan|null{
 const pkg=regular(root,'package.json')
 if(pkg){
  let script:unknown
  try{script=JSON.parse(fs.readFileSync(pkg,'utf8'))?.scripts?.test}catch{}
  if(typeof script==='string'&&script.trim()&&!/no test specified/i.test(script)){
   const cli=npmCli()
   return cli?{label:'npm test',cmd:process.execPath,args:[cli,'test','--ignore-scripts','--no-update-notifier','--no-fund','--no-audit','--color=false']}
    :{label:'npm test',unavailable:'npm을 찾지 못했습니다.'}
  }
 }
 const pyproject=regular(root,'pyproject.toml')
 const setup=regular(root,'setup.cfg')
 const pytest=regular(root,'pytest.ini')||(pyproject&&/^\[tool\.pytest/m.test(fs.readFileSync(pyproject,'utf8')))||(setup&&/^\[tool:pytest\]/m.test(fs.readFileSync(setup,'utf8')))
 if(pytest)return {label:'python -m pytest -q',cmd:win?'python':'python3',args:['-m','pytest','-q','-p','no:cacheprovider','--color=no']}
 return null
}

/** TypeScript checker diagnostics (the engine behind tsserver) using the project's own compiler, never emitting files. */
export function diagnosticsPlan(root:string):Plan|null{
 if(!regular(root,'tsconfig.json'))return null
 const languageServer=path.join(root,'node_modules/typescript-language-server/lib/cli.mjs')
 if(fs.existsSync(languageServer)&&fs.realpathSync(languageServer)===languageServer)
  return {label:'TypeScript LSP (first 10 tracked TS files)',cmd:process.execPath,args:[path.join(import.meta.dirname,'lsp.mjs')]}
 const label='tsc --noEmit'
 const tsc=path.join(root,'node_modules','typescript','bin','tsc')
 try{
  if(!fs.lstatSync(tsc).isFile()||!fs.realpathSync(tsc).startsWith(root+path.sep))throw Error()
 }catch{return {label,unavailable:'프로젝트에 node_modules/typescript가 없습니다. 의존성을 설치한 뒤 다시 실행하세요.'}}
 return {label,cmd:process.execPath,args:[tsc,'-p','tsconfig.json','--noEmit','--pretty','false']}
}

export function parseStatus(raw:string){
 let branch=''
 const entries:{x:string,y:string,path:string}[]=[]
 let hidden=0,more=0
 for(const part of raw.split('\0')){
  if(part.startsWith('## ')){branch=clean(part.slice(3),200);continue}
  const m=/^([ MADRCUT?!])([ MADRCUT?!]) (.+)$/s.exec(part)
  if(!m)continue
  if(privatePath(m[3].replace(/\/$/,''))||unsafeName.test(m[3])){hidden++;continue}
  if(entries.length>=MAX_STATUS){more++;continue}
  entries.push({x:m[1],y:m[2],path:m[3]})
 }
 return {branch,entries,hidden,more}
}

export function parseDiagnostics(raw:string,root:string){
 const diagnostics:Diagnostic[]=[]
 let hidden=0,more=0
 for(const line of raw.split(/\r?\n/)){
  const m=/^(.+?)\((\d+),(\d+)\): (error|warning|message) (TS\d+): (.*)$/.exec(line)||/^()()()(error|warning|message) (TS\d+): (.*)$/.exec(line)
  if(!m)continue
  let file=m[1]
  if(file&&path.isAbsolute(file)){
   const rel=path.relative(root,file)
   file=rel.startsWith('..')||path.isAbsolute(rel)?'(외부) '+path.basename(file):rel
  }
  file=file.replace(/\\/g,'/')
  if(file&&(privatePath(file)||unsafeName.test(file))){hidden++;continue}
  if(diagnostics.length>=MAX_DIAG){more++;continue}
  diagnostics.push({file,line:Number(m[2]||0),col:Number(m[3]||0),severity:m[4],code:m[5],message:clean(m[6],600)})
 }
 return {diagnostics,hidden,more}
}

export function devTools(root:string,limits:Partial<Limits>={}){
 const lim:Limits={...defaults,...limits}
 const active=new Set<ChildProcess>()
 let busy=false,closed=false

 function run(cmd:string,args:string[],timeout:number):Promise<Raw>{
  return new Promise(resolve=>{
   const start=Date.now()
   const chunks:Buffer[]=[]
   let size=0,truncated=false,timedOut=false,settled=false
   let timer:NodeJS.Timeout|undefined,hard:NodeJS.Timeout|undefined
   let child:ChildProcess
   try{child=spawn(cmd,args,{cwd:root,env:cmd==='git'?{...childEnv(),GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:win?'NUL':'/dev/null'}:childEnv(),shell:false,windowsHide:true,detached:!win,stdio:['ignore','pipe','pipe']})}
   catch{return resolve({exitCode:null,timedOut,truncated,ms:0,text:'',failed:true})}
   active.add(child)
   const finish=(code:number|null,failed=false)=>{
    if(settled)return
    settled=true
    clearTimeout(timer);clearTimeout(hard)
    active.delete(child)
    child.stdout?.destroy();child.stderr?.destroy()
    resolve({exitCode:code,timedOut,truncated,ms:Date.now()-start,text:Buffer.concat(chunks).toString('utf8'),failed})
   }
   // Kill the whole process tree, then stop waiting even if a grandchild keeps the pipes open.
   const stop=()=>{killTree(child);hard??=setTimeout(()=>finish(null),5000)}
   const take=(b:Buffer)=>{
    if(truncated)return
    const room=lim.output-size
    if(b.length>room){chunks.push(b.subarray(0,room));size=lim.output;truncated=true;stop()}
    else{chunks.push(b);size+=b.length}
   }
   child.stdout!.on('data',take)
   child.stderr!.on('data',take)
   timer=setTimeout(()=>{timedOut=true;stop()},timeout)
   child.once('error',()=>finish(null,true))
   child.once('close',code=>finish(code))
  })
 }
 const git=(args:string[])=>run('git',[...GIT,...args],lim.git)
 const base=(action:Action,command:string,r?:Raw):Result=>({
  action,command,ok:!!r&&!r.failed&&r.exitCode===0&&!r.timedOut&&!r.truncated,
  exitCode:r?.exitCode??null,timedOut:!!r?.timedOut,truncated:!!r?.truncated,ms:r?.ms??0,output:''
 })
 const refuse=(action:Action,command:string,output:string):Result=>({...base(action,command),output})
 const failure=(r:Raw,fallback:string)=>r.failed?'명령을 실행하지 못했습니다. PATH에서 실행 파일을 확인하세요.':r.timedOut?'시간 한도를 넘어 중단했습니다.':mask(r.text).trim()||fallback

 // Git configuration can name filter programs that status and diff would run; refuse instead.
 async function gitReady(action:Action,command:string){
  const top=await git(['rev-parse','--show-prefix'])
  if(top.exitCode!==0||top.text.trim())return refuse(action,command,top.failed?failure(top,''):'Git 저장소 최상위 폴더에서만 사용할 수 있습니다.')
  const filters=await git(['config','--get-regexp','^filter\\.'])
  if(filters.exitCode!==1||filters.truncated||filters.timedOut)return refuse(action,command,'Git filter 드라이버가 설정된 저장소에서는 외부 프로그램 실행을 막기 위해 상태와 비교를 제공하지 않습니다.')
  return null
 }

 async function status():Promise<Result>{
  const command='git status --porcelain -z --branch'
  const blocked=await gitReady('status',command)
  if(blocked)return blocked
  const r=await git(['status','--porcelain=v1','-z','--branch','--no-renames','--untracked-files=normal','--ignore-submodules=dirty'])
  if(!r.truncated&&r.exitCode!==0)return {...base('status',command,r),output:failure(r,'상태를 읽지 못했습니다.')}
  const parsed=parseStatus(r.text)
  const lines=['## '+(parsed.branch||'(분기 정보 없음)'),...parsed.entries.map(e=>e.x+e.y+' '+e.path)]
  if(!parsed.entries.length&&!parsed.hidden&&!r.truncated)lines.push('작업 트리가 깨끗합니다.')
  if(r.truncated)lines.push('출력 한도를 넘어 일부 항목만 표시합니다.')
  if(parsed.hidden)lines.push(`비공개 규칙으로 숨긴 항목 ${parsed.hidden}개`)
  if(parsed.more)lines.push(`표시 한도를 넘은 항목 ${parsed.more}개`)
  return {...base('status',command,r),...parsed,output:lines.join('\n')}
 }

 async function diff():Promise<Result>{
  const command='git diff HEAD --stat --patch'
  const blocked=await gitReady('diff',command)
  if(blocked)return blocked
  const head=await git(['rev-parse','--verify','-q','HEAD'])
  if(head.exitCode!==0)return refuse('diff',command,'커밋이 없어 HEAD와 비교할 수 없습니다.')
  const names=await git(['diff','HEAD','--name-only','-z','--no-renames','--no-ext-diff','--no-textconv','--ignore-submodules=dirty'])
  if(names.exitCode!==0||names.truncated)return {...base('diff',command,names),output:failure(names,'변경 목록을 읽지 못했습니다.')}
  const all=names.text.split('\0').filter(Boolean)
  const files:string[]=[]
  let hidden=0,more=0,length=0
  for(const name of all){
   if(privatePath(name)||unsafeName.test(name)){hidden++;continue}
   if(files.length>=MAX_DIFF_FILES||length+name.length>MAX_PATHSPEC){more++;continue}
   files.push(name);length+=name.length+1
  }
  const notes=[...hidden?[`비공개 규칙으로 숨긴 파일 ${hidden}개`]:[],...more?[`표시 한도를 넘은 파일 ${more}개`]:[],'추적하지 않는 새 파일은 비교에 포함되지 않습니다.']
  if(!files.length)return {...base('diff',command,names),files,hidden,more,output:['HEAD와 비교해 표시할 변경이 없습니다.',...notes].join('\n')}
  const r=await git(['diff','HEAD','--no-ext-diff','--no-textconv','--no-color','--no-renames','--ignore-submodules=dirty','--stat=120','--patch','-U3','--',...files])
  return {...base('diff',command,r),files,hidden,more,output:(r.exitCode===0?mask(r.text).trimEnd():failure(r,'비교를 만들지 못했습니다.'))+'\n\n'+notes.join('\n')}
 }

 async function test():Promise<Result>{
  const plan=testPlan(root)
  if(!plan)return refuse('test','','package.json의 test 스크립트나 pytest 설정을 찾지 못했습니다.')
  if(!plan.cmd)return refuse('test',plan.label,plan.unavailable!)
  const r=await run(plan.cmd,plan.args!,lim.test)
  return {...base('test',plan.label,r),output:r.failed?failure(r,''):mask(r.text).trimEnd()+(r.timedOut?'\n\n[시간 한도를 넘어 중단했습니다]':r.truncated?'\n\n[출력 한도를 넘어 중단했습니다]':'')}
 }

 async function diagnostics():Promise<Result>{
  const plan=diagnosticsPlan(root)
  if(!plan)return refuse('diagnostics','','루트에 tsconfig.json이 없어 진단할 수 없습니다. 현재 TypeScript 진단만 지원합니다.')
  if(!plan.cmd)return refuse('diagnostics',plan.label,plan.unavailable!)
  const r=await run(plan.cmd,plan.args!,lim.diagnostics)
  const parsed=parseDiagnostics(r.text,root)
  const finished=!r.failed&&!r.timedOut&&!r.truncated&&r.exitCode!==null
  const lines=parsed.diagnostics.map(d=>`${d.file||'(프로젝트)'}${d.line?`:${d.line}:${d.col}`:''} ${d.severity} ${d.code}: ${d.message}`)
  if(finished&&!parsed.diagnostics.length&&!parsed.hidden)lines.push(r.exitCode===0?'문제가 없습니다.':mask(r.text).trim()||'진단 도구가 실패했습니다.')
  if(parsed.hidden)lines.push(`비공개 규칙으로 숨긴 진단 ${parsed.hidden}개`)
  if(parsed.more)lines.push(`표시 한도를 넘은 진단 ${parsed.more}개`)
  if(!finished)lines.push(failure(r,'진단을 끝내지 못했습니다.'))
  return {...base('diagnostics',plan.label,r),...parsed,ok:finished&&r.exitCode===0,output:lines.join('\n')}
 }

 function help():Result{
  const t=testPlan(root),d=diagnosticsPlan(root)
  const s=(ms:number)=>Math.round(ms/1000)+'초'
  const output=[
   'status       Git 작업 트리 상태 (git status, 읽기 전용)',
   'diff         HEAD 대비 추적 파일 변경 (git diff HEAD)',
   `test         ${t?t.label+(t.unavailable?' · 사용 불가: '+t.unavailable:''):'감지된 테스트 구성 없음'}`,
   `diagnostics  ${d?d.label+(d.unavailable?' · 사용 불가: '+d.unavailable:''):'tsconfig.json 없음 (TypeScript만 지원)'}`,
   'help         이 도움말',
   '',
   `한도: Git ${s(lim.git)}, 테스트 ${s(lim.test)}, 진단 ${s(lim.diagnostics)}, 출력 ${Math.round(lim.output/1024)} KiB. 한 번에 하나만 실행합니다.`,
   '임의 명령은 받지 않습니다. 테스트와 진단은 프로젝트의 스크립트와 컴파일러를 실행하므로 신뢰하는 저장소에서만 쓰세요.',
   '비공개 규칙(숨김 파일, 설정, 비밀 등)에 걸리는 경로는 상태·비교·진단에서 숨깁니다.'
  ].join('\n')
  return {...refuse('help','help',output),ok:true,test:t&&!t.unavailable?t.label:null,checker:d&&!d.unavailable?d.label:null,limits:lim}
 }

 return {
  get busy(){return busy},
  async run(action:string):Promise<Result>{
   if(!(actions as readonly string[]).includes(action))throw Object.assign(Error('Unsupported action'),{code:'action'})
   if(closed)throw Object.assign(Error('Closed'),{code:'closed'})
   if(busy)throw Object.assign(Error('Busy'),{code:'busy'})
   busy=true
   try{
    switch(action as Action){
     case 'status':return await status()
     case 'diff':return await diff()
     case 'test':return await test()
     case 'diagnostics':return await diagnostics()
     default:return help()
    }
   }finally{busy=false}
  },
  close(){closed=true;for(const child of active)killTree(child)}
 }
}
