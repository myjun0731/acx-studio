// Local operator console. No shell commands from project data or browser inputs.
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import os from 'node:os'
export function once(dir:string,key:string,fn:()=>unknown){
 if(!/^[a-f0-9]{64}$/.test(key))throw Error('Invalid operation id')
 fs.mkdirSync(dir,{recursive:true,mode:0o700})
 const receipt=path.join(dir,key)
 fs.writeFileSync(receipt,'pending',{flag:'wx',mode:0o600})
 const result=fn()
 fs.writeFileSync(receipt,'finished')
 return result
}
const runner=path.resolve(import.meta.dirname,'../../../plugins/sdlc/runner/acx.cjs')
export function operate(root:string,action:string,slug:string,confirm?:string){
 root=fs.realpathSync.native(root)
 if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(slug))throw Error('Invalid task id')
 function git(...args:string[]){
  const p=spawnSync('git',['-c','core.hooksPath='+path.join(root,'.git','studio-disabled-hooks'),...args],{cwd:root,encoding:'utf8',windowsHide:true})
  if(p.status!==0)throw Error(p.stderr||'Git unavailable')
  return p.stdout.trim()
 }
 if(path.relative(fs.realpathSync.native(git('rev-parse','--show-toplevel')),root)!=='')throw Error('Select repository root')
 const head=git('rev-parse','HEAD')
 const target=path.join(path.dirname(root),path.basename(root)+'-studio-'+slug)
 const branch='studio/task-'+slug
 if(action==='worktrees')return git('worktree','list','--porcelain')
 if(action==='isolate'){
  if(fs.existsSync(target))throw Error('Workspace exists')
  if(confirm!==head)return {head,branch,target,confirm:'Repeat with the full approved HEAD as the last argument'}
  git('worktree','add','-b',branch,target,head)
  return {target,branch,head}
 }
 if(action==='compare'){
  const tip=git('rev-parse','--verify','refs/heads/'+branch)
  const base=git('merge-base',head,tip)
  const changes=(ref:string)=>git('diff','--name-only',base,ref).split('\n').filter(Boolean)
  const own=changes(head),incoming=changes(tip)
  return {head,tip,base,incoming,conflicts:incoming.filter(f=>own.includes(f)),uncommitted:git('status','--porcelain')}
 }
 const args:Record<string,string[]>={next:['next'],verify:['state','verify'],recovery:['state','recovery'],jobs:['job','list'],calls:['calls'],validate:['validate'],handoff:['run'],resume:['resume']}
 if(!Object.hasOwn(args,action))throw Error('Unknown action')
 const dir=path.join(root,'.sdlc',slug)
 const file=path.join(dir,'state.json')
 if(fs.realpathSync(file)!==file)throw Error('Invalid state path')
 function invoke(){
  const r=spawnSync(process.execPath,[runner,...args[action],slug,'--repo',root,'--json'],{cwd:root,encoding:'utf8',windowsHide:true})
  const waiting=['handoff','resume'].includes(action)&&r.status===3
  if(!waiting&&r.status!==0)throw Error(r.stderr||r.stdout||'Runner failed')
  return {waiting,result:JSON.parse(r.stdout)}
 }
 if(['handoff','resume'].includes(action)){
  const state=JSON.parse(fs.readFileSync(file,'utf8'))
  const step=state.stage==='analysis'?'analyze':state.stage
  if(!['analyze','design','implement','test','review','report'].includes(step))throw Error('Invalid stage')
  const hash=createHash('sha256').update(JSON.stringify([root,head,action,slug]))
  for(const name of ['state.json','01-analysis.md','02-design.md','02-tasks.json','run/handoff/'+step+'.result.json']){
   const f=path.join(dir,name)
   if(fs.existsSync(f)){
    if(fs.realpathSync(f)!==f)throw Error('Invalid artifact path')
    hash.update(name).update(createHash('sha256').update(fs.readFileSync(f)).digest())
   }
  }
  const token=hash.digest('hex')
  if(confirm!==token)return {action,step,token,confirm:'Review artifacts, then repeat with this token. Never retry blindly.'}
  if(!process.stdin.isTTY)throw Error('Interactive terminal required')
  return once(path.join(os.homedir(),'.config','act','studio','receipts'),token,invoke)
 }
 return invoke()
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [root,action,slug='all',confirm]=process.argv.slice(2)
 console.log(JSON.stringify(operate(root,action,slug,confirm),null,2))
}
