import fs from 'node:fs'
import path from 'node:path'
import {executable} from './stages.ts'

// Metadata only. Result validation and consumption belong to the runner.
export function handoffStatus(root:string,slug:string,stage:string){
 if(!/^[\w.-]+$/.test(slug)||slug==='.'||slug==='..'||!executable.some(s=>s===stage))return 'none'
 const step=stage==='analysis'?'analyze':stage
 let dir=root
 try{
  dir=fs.realpathSync(root)
  for(const part of ['.sdlc',slug,'run','handoff']){
   dir=path.join(dir,part)
   const stat=fs.lstatSync(dir,{throwIfNoEntry:false})
   if(!stat)return 'none'
   if(!stat.isDirectory()||stat.isSymbolicLink()||path.relative(dir,fs.realpathSync(dir)))return 'blocked'
  }
  for(const suffix of ['.result.json','.md']){
   const stat=fs.lstatSync(path.join(dir,step+suffix),{throwIfNoEntry:false})
   if(!stat)continue
   if(!stat.isFile()||stat.nlink!==1)return 'blocked'
   return suffix==='.md'?'waiting':'received'
  }
  return 'none'
 }catch{return 'blocked'}
}
