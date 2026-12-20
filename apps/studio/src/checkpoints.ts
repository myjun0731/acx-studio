// Operator-only committed snapshots. Recovery never rewrites the source checkout.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

export function checkpoint(root:string,action:string,id:string,confirmation=''){
 if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(id))throw Error('Invalid checkpoint id')
 if(!['save','fork','recover'].includes(action))throw Error('Expected save, fork or recover')
 root=fs.realpathSync.native(root)
 function git(dir:string,...args:string[]){
  return execFileSync('git',['-c','core.hooksPath='+path.join(root,'.git','disabled-studio-hooks'),'-c','protocol.allow=never',...args],{
   cwd:dir,encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024,timeout:60000
  }).trimEnd()
 }
 const repo=(...args:string[])=>git(root,...args)
 if(path.relative(root,fs.realpathSync.native(repo('rev-parse','--show-toplevel'))))throw Error('Repository root required')
 const clean=()=>{if(repo('status','--porcelain','--untracked-files=all'))throw Error('Preserve changes: commit or isolate edits before continuing')}
 clean()
 const ref='refs/acx/checkpoints/'+id
 const head=repo('rev-parse','HEAD')
 const saved=action==='save'?head:repo('rev-parse','--verify',ref+'^{commit}')
 const patch=repo('diff','--no-ext-diff','--no-textconv','--no-color',head,saved,'--')
 const branch='studio/'+action+'-'+id
 const target=path.join(path.dirname(root),path.basename(root)+'-'+action+'-'+id)
 const plan={action,id,root,head,saved,patch,...(action==='save'?{}:{branch,target})}
 const token=createHash('sha256').update(JSON.stringify(plan)).digest('hex')
 if(!confirmation)return {...plan,token,applied:false}
 if(confirmation!==token)throw Error('Checkpoint changed; review the new diff')
 if(action==='save'){
  repo('update-ref',ref,head,'0'.repeat(head.length))
 }else{
  if(fs.existsSync(target))throw Error('Destination already exists')
  // Reserve a fresh empty directory. Never remove a failed or modified worktree.
  fs.mkdirSync(target,{mode:0o700})
  repo('worktree','add','--quiet','-b',branch,target,action==='fork'?saved:head)
  if(action==='recover'){
   if(git(target,'status','--porcelain','--ignored'))throw Error('Unexpected candidate edits; inspect '+target)
   git(target,'restore','--source='+saved,'--staged','--worktree','--','.')
  }
  if(git(target,'write-tree')!==repo('rev-parse',saved+'^{tree}'))throw Error('Candidate tree mismatch')
 }
 return {...plan,applied:true}
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===path.resolve(process.argv[1])){
 const [root,action,id,confirmation]=process.argv.slice(2)
 console.log(JSON.stringify(checkpoint(root,action,id,confirmation),null,2))
}
