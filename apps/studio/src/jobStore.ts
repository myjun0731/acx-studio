import {pin8} from './customer8.ts'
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
 pin8(root,folder,write)
 if(process.platform==='win32'&&write){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'acx-dacl-'))
  const save=path.join(tmp,'access.txt')
  try{
   for(const target of [folder,...['','-wal','-shm','-journal'].map(s=>path.join(folder,'analysis.sqlite'+s)).filter(f=>fs.existsSync(f))]){
    execFileSync(path.join(process.env.SystemRoot!,'System32','icacls.exe'),[target,'/save',save,'/q','/l'],
     {windowsHide:true,timeout:5000,stdio:'ignore',env:{SystemRoot:process.env.SystemRoot}})
    const lines=fs.readFileSync(save,'utf16le').replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/)
    if(lines.length!==2||lines[0]!==path.basename(target)||!restrictedAcl(lines[1]))throw Error('Unsafe job ACL')
    fs.unlinkSync(save)
   }
  }finally{fs.rmSync(tmp,{recursive:true,force:true})}
 }
 return path.join(folder,'analysis.sqlite')
}

// icacls /save returns a DACL in SDDL. Reject unrecognized ACE forms and
// broad write grants even when a more specific deny ACE might override them.
export function restrictedAcl(dacl:string){
 if(!/^D:(?:AI|AR|P)*(?:\([^()]+\))+$/.test(dacl))return false
 for(const match of dacl.matchAll(/\(([^()]+)\)/g)){
  const fields=match[1].split(';')
  const [type,,rights,,,sid]=fields
  if(fields.length!==6||!['A','D'].includes(type)||!sid)return false
  if(type==='D'||!['WD','AU','BU','S-1-1-0','S-1-5-11','S-1-5-32-545'].includes(sid))continue
  if(/^0x[0-9a-f]{1,8}$/i.test(rights)){
   if(Number(rights)&0x500d0156)return false
  }else if(!/^(?:FR|FX|GR|GX|RC)+$/.test(rights))return false
 }
 return true
}
