// Local operator actions. Browser entry additionally requires trusted project opt-in.
import {childEnv} from './devtools.ts'
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
const guard=createRequire(import.meta.url)('../../../plugins/sdlc/runner/api.cjs').guard
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
function git(cwd:string,...args:string[]){
 const p=spawnSync('git',args,{cwd,windowsHide:true,encoding:'utf8',timeout:60000})
 if(p.status!==0)throw Error((p.stderr||p.stdout||'git failed').slice(0,2000))
 return p.stdout.trim()
}
function clean(dir:string,includeIgnored=false){
 const status=git(dir,'status','--porcelain','--untracked-files=all',...(includeIgnored?['--ignored']:[]))
 if(status)throw Error('Uncommitted or unmanaged files in '+dir)
}
export function integrate(root:string,action:string,ids:string[],token='',minimal=false){
 const common=fs.realpathSync(git(root,'rev-parse','--path-format=absolute','--git-common-dir'))
 const lock=path.join(common,'acx-integration.lock')
 if(action==='inspect-lock'||action==='recover-lock'){
  const stat=fs.lstatSync(lock)
  if(!stat.isFile()||stat.nlink!==1||stat.size>20)throw Error('Invalid integration lock')
  const pid=Number(fs.readFileSync(lock,'utf8'))
  if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Invalid owner')
  const confirmation=digest([common,pid,stat.ino,stat.birthtimeMs])
  let gone=false
  try{process.kill(pid,0)}catch(e:any){gone=e.code==='ESRCH'}
  if(action==='inspect-lock')return {pid,gone,confirmation}
  if(!gone||confirmation!==token)throw Error('Live or changed integration owner')
  const claim=lock+'.recovery'
  fs.writeFileSync(claim,String(process.pid),{flag:'wx',mode:0o600})
  try{
   const current=fs.lstatSync(lock)
   if(current.ino!==stat.ino||current.birthtimeMs!==stat.birthtimeMs||fs.readFileSync(lock,'utf8')!==String(pid))throw Error('Lock changed')
   fs.unlinkSync(lock)
   return {recovered:true}
  }finally{fs.unlinkSync(claim)}
 }
 fs.writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600})
 try{return perform(root,action,ids,token,minimal)}
 finally{fs.unlinkSync(lock)}
}
function perform(root:string,action:string,ids:string[],token:string,minimal:boolean){
 root=fs.realpathSync.native(root)
 const repo=(...args:string[])=>git(root,...args)
 if(path.relative(root,fs.realpathSync.native(repo('rev-parse','--show-toplevel'))))throw Error('Repository root required')
 if(!ids.length||ids.length>8||new Set(ids).size!==ids.length||ids.some(id=>!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(id)))throw Error('Expected 1–8 distinct task IDs')
 const name=digest([root,ids]).slice(0,20)
 const candidate=path.join(path.dirname(root),'acx-candidate-'+name)
 const receipt=path.resolve(root,repo('rev-parse','--git-path','studio-'+name+'.json'))
 const current=()=>repo('rev-parse','HEAD')
 const tasks=()=>ids.map(id=>repo('rev-parse','--verify','refs/heads/studio/task-'+id))
 const branch=()=>repo('symbolic-ref','HEAD')
 const save=(data:object)=>{
  const tmp=receipt+'.'+process.pid
  fs.writeFileSync(tmp,JSON.stringify(data),{flag:'wx'})
  fs.renameSync(tmp,receipt)
 }
 if(action==='prepare'){
  clean(root)
  if(fs.existsSync(candidate))throw Error('Candidate path already exists')
  const base=current(),ref=branch(),tips=tasks()
  let head=base
  for(const tip of tips){
   const tree=repo('merge-tree','--write-tree',head,tip)
   head=repo('commit-tree',tree,'-p',head,'-p',tip,'-m','Integrate Studio tasks '+ids.join(', '))
  }
  const record={base,ref,tips,head,passed:false}
  fs.writeFileSync(receipt,JSON.stringify(record),{flag:'wx'})
  try{repo('worktree','add','--detach',candidate,head)}
  catch(e){if(!fs.existsSync(candidate))fs.unlinkSync(receipt);throw e}
  return {candidate,...record,changes:repo('diff','--stat',base,head)}
 }
 const record=JSON.parse(fs.readFileSync(receipt,'utf8'))
 const {head,base,ref,tips}=record
 if(![head,base,...tips].every(x=>typeof x==='string'&&/^[a-f0-9]{40,64}$/.test(x)))throw Error('Invalid receipt')
 if(action==='status')return {...record,candidate,integrated:current()===head,exists:fs.existsSync(candidate),changes:repo('diff','--no-ext-diff','--no-textconv','--stat',base,head)}
 function intact(){
  const shared=(dir:string)=>fs.realpathSync(git(dir,'rev-parse','--path-format=absolute','--git-common-dir'))
  if(path.relative(shared(root),shared(candidate)))throw Error('Candidate belongs to another repository')
  if(path.relative(candidate,fs.realpathSync(candidate))||git(candidate,'rev-parse','HEAD')!==head||git(candidate,'rev-parse','--abbrev-ref','HEAD')!=='HEAD')throw Error('Candidate changed')
  clean(candidate,true)
 }
 intact()
 if(action==='cleanup'){
  if(token!==head)throw Error('Confirm candidate HEAD')
  repo('worktree','remove',candidate)
  fs.unlinkSync(receipt)
  return {removed:candidate}
 }
 function fresh(){
  clean(root)
  if(current()!==base||branch()!==ref||digest(tasks())!==digest(tips))throw Error('Source changed, prepare and test again')
 }
 fresh()
 const suite=action==='test-files'?'**/*.test.{js,cjs,mjs}':action==='test'?'default':record.suite
 const approval=digest([root,ref,base,tips,head,suite])
 if(action==='test'||action==='test-files'){
  if(token!==head)throw Error('Review the candidate and confirm HEAD before running its tests')
  save({...record,passed:false})
  if(guard.check(candidate,suite==='default'?'node --test':'node --test '+suite).decision!=='allow')throw Error('Test command requires approval or was denied')
  const env:NodeJS.ProcessEnv=minimal?childEnv():{...process.env}
  delete env.NODE_TEST_CONTEXT
  delete env.NODE_OPTIONS
  const result=spawnSync(process.execPath,['--test','--test-reporter=tap',...(suite==='default'?[]:[suite])],{cwd:candidate,env,windowsHide:true,encoding:'utf8',timeout:180000,maxBuffer:8*1024*1024})
  if(result.status!==0||!/^# pass [1-9]/m.test(result.stdout))throw Error('Tests failed or no tests passed: '+(result.stderr||result.stdout||'').slice(-1200))
  intact()
  fresh()
  save({...record,suite,passed:true})
  return {head,suite,approval,summary:result.stdout.split('\n').slice(-10)}
 }
 if(action!=='merge'||!record.passed||approval!==token)throw Error('Successful tests and exact approval required')
 repo('merge','--ff-only','--no-edit','--no-overwrite-ignore',head)
 return {merged:current(),candidate}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [root,action,ids,token]=process.argv.slice(2)
 console.log(JSON.stringify(integrate(root,action,ids.split(','),token),null,2))
}
