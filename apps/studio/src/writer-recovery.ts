// Local operator only. No HTTP routes, timer, implicit unlock or stale-age heuristic.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createInterface} from 'node:readline/promises'

function owner(file:string){
 if(process.platform!=='win32'){
  const uid=process.getuid?.()
  if(uid===undefined||fs.lstatSync(file).uid!==uid)throw Error('Operator must own the lock and parent')
  return String(uid)
 }
 // Windows Node stats report uid=0 universally. Compare actual security identifiers.
 const cmd=path.join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe')
 const script=`$ErrorActionPreference='Stop'
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 if([IO.Directory]::Exists($env:ACX_LOCK_PATH)){$acl=[IO.Directory]::GetAccessControl($env:ACX_LOCK_PATH)}
 else{$acl=[IO.File]::GetAccessControl($env:ACX_LOCK_PATH)}
 $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
 if($owner -ne $sid){throw 'Operator must own the lock and parent'}
 $sid`
 const sid=execFileSync(cmd,['-NoProfile','-NonInteractive','-Command',script],{
  env:{...process.env,ACX_LOCK_PATH:file},encoding:'utf8',windowsHide:true,timeout:10000
 }).trim()
 if(!/^S-1-[0-9-]+$/.test(sid))throw Error('Cannot verify lock ownership')
 return sid
}

function location(root:string,slug:string){
 if(!/^[a-z0-9][a-z0-9-]*$/.test(slug))throw Error('Invalid slug')
 const resolved=path.resolve(root)
 if(path.relative(resolved,fs.realpathSync(resolved))||!fs.lstatSync(resolved).isDirectory())throw Error('Invalid repository directory')
 const gitRoot=execFileSync('git',['rev-parse','--show-toplevel'],{cwd:resolved,encoding:'utf8',windowsHide:true}).trimEnd()
 if(path.relative(fs.realpathSync.native(resolved),fs.realpathSync.native(gitRoot)))throw Error('Repository root required')
 const parent=path.join(resolved,'.sdlc')
 if(!fs.lstatSync(parent).isDirectory()||path.relative(parent,fs.realpathSync(parent)))throw Error('Invalid state directory')
 return path.join(parent,'.'+slug+'.writer')
}

function fingerprint(file:string){
 const st=fs.lstatSync(file,{bigint:true})
 if(!st.isFile()||st.nlink!==1n||st.size>10n)throw Error('Expected one regular writer file')
 const text=fs.readFileSync(file,'utf8')
 if(!/^[1-9][0-9]{0,9}$/.test(text)||Number(text)>2147483647)throw Error('Invalid PID')
 return {pid:Number(text),identity:[st.dev,st.ino,st.ctimeNs,st.mtimeNs,st.birthtimeNs].map(String)}
}

function gone(pid:number){
 try{process.kill(pid,0);return false}
 catch(err:any){
  if(err.code==='ESRCH')return true
  throw Error('Cannot confirm writer exit')
 }
}

export function inspectWriter(root:string,slug:string){
 const file=location(root,slug)
 const first=fingerprint(file)
 const sid=owner(file)
 if(owner(path.dirname(file))!==sid)throw Error('Owner mismatch')
 const current=fingerprint(file)
 if(JSON.stringify(first)!==JSON.stringify(current))throw Error('Writer changed during inspection')
 const stale=gone(current.pid)
 const digest=createHash('sha256').update(JSON.stringify([file,sid,current])).digest('hex')
 return {file,pid:current.pid,stale,digest}
}

export function releaseWriter(root:string,slug:string,confirmedDigest:string){
 const file=location(root,slug)
 const guard=file+'.manual-recovery'
 fs.writeFileSync(guard,String(process.pid),{flag:'wx',mode:0o600})
 try{
  const review=inspectWriter(root,slug)
  if(!review.stale)throw Error('Writer is alive')
  if(confirmedDigest!==review.digest)throw Error('Writer changed; inspect again')
  // The matching writer is dead. No cooperating writer can replace its file until unlink.
  if(!gone(review.pid))throw Error('PID reused')
  fs.unlinkSync(file)
 }finally{fs.unlinkSync(guard)}
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===path.resolve(process.argv[1])){
 const [root,slug,action]=process.argv.slice(2)
 const info=inspectWriter(root,slug)
 console.log(JSON.stringify(info,null,2))
 if(action==='release'){
  if(!info.stale||!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Requires dead writer and interactive terminal')
  const reader=createInterface({input:process.stdin,output:process.stdout})
  try{
   const confirmation=await reader.question('After reviewing state and stopping other writers, type the full digest to release this lock: ')
   releaseWriter(root,slug,confirmation)
   console.log('Writer lock released. Inspect state before continuing.')
  }finally{reader.close()}
 }
}
