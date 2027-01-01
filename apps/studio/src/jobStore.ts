import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'

export function validateStore(folder:string){
 const home=path.resolve(os.homedir()),rel=path.relative(home,folder)
 if(!rel||rel.startsWith('..')||path.isAbsolute(rel))throw Error('Storage outside home')
 let dir=home
 for(const part of rel.split(path.sep)){
  dir=path.join(dir,part)
  const stat=fs.lstatSync(dir)
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Unsafe storage component')
  if(process.getuid&&(stat.uid!==process.getuid()||(stat.mode&0o022)!==0))throw Error('Storage ownership or permissions')
 }
 for(const suffix of ['','-wal','-shm','-journal']){
  const file=path.join(folder,'analysis.sqlite'+suffix)
  const stat=fs.lstatSync(file,{throwIfNoEntry:false})
  if(stat&&(!stat.isFile()||stat.nlink!==1||process.getuid&&(stat.uid!==process.getuid()||(stat.mode&0o022)!==0)))throw Error('Invalid analysis store')
 }
}
export function jobFile(root:string,write:boolean){
 const real=fs.realpathSync(root)
 if(path.relative(root,real))throw Error('Use canonical project path')
 const hash=createHash('sha256').update(JSON.stringify(real)).digest('hex')
 const home=os.homedir()
 let folder=home
 for(const part of ['.config','act','studio',hash]){
  folder=path.join(folder,part)
  if(write&&!fs.existsSync(folder))fs.mkdirSync(folder,{mode:0o700})
  const stat=fs.lstatSync(folder)
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Invalid job folder')
 }
 validateStore(folder)
 if(process.platform==='win32'&&write){
  const exe=path.join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const check=`$ErrorActionPreference='Stop'
   $p=$env:ACX_CHECK_DIR
   $targets=@($p)+@(Get-ChildItem -LiteralPath $p -Force -Filter 'analysis.sqlite*' | ForEach-Object {$_.FullName})
   foreach($item in $targets){
    $acl=(Get-Item -LiteralPath $item -Force).GetAccessControl()
    foreach($a in $acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])){
     if($a.IdentityReference.Value -in @('S-1-1-0','S-1-5-11','S-1-5-32-545') -and $a.AccessControlType -eq 'Allow' -and ([int]$a.FileSystemRights -band 0xD0156)){exit 1}
    }
   }`
  execFileSync(exe,['-NoProfile','-NonInteractive','-Command',check],{windowsHide:true,timeout:20000,stdio:'ignore',env:{SystemRoot:process.env.SystemRoot,windir:process.env.SystemRoot,TEMP:os.tmpdir(),TMP:os.tmpdir(),USERPROFILE:os.homedir(),ACX_CHECK_DIR:folder}})
 }
 return path.join(folder,'analysis.sqlite')
}
