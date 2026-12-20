import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'

// Run only from a trusted, extracted release.
if(Number(process.versions.node.split('.')[0])<24) throw Error('Node.js 24+ required')
const source=path.resolve(import.meta.dirname,'../..')
const parent=path.join(os.homedir(),'.local/share/acx-studio')
const dest=path.join(parent,'1.0.0')
if(fs.existsSync(dest)&&(!fs.existsSync(path.join(dest,'.studio-install'))||fs.lstatSync(dest).isSymbolicLink()))
  throw Error('Existing unmanaged installation: '+dest)
fs.mkdirSync(parent,{recursive:true})
const temp=fs.mkdtempSync(path.join(parent,'stage-'))
const backup=path.join(parent,'previous-'+randomUUID())
for(const item of ['apps/studio/launch.mjs','apps/studio/package.json','apps/studio/src','apps/studio/dist','plugins','schemas','acx.config.json']){
  fs.cpSync(path.join(source,item),path.join(temp,item),{recursive:true,filter:p=>{
    if(['node_modules','__pycache__','.git'].includes(path.basename(p)))return false
    if(fs.lstatSync(p).isSymbolicLink())throw Error('Unexpected link: '+p)
    return true
  }})
}
fs.accessSync(path.join(temp,'apps/studio/dist/index.html'))
execFileSync(process.execPath,['--input-type=module','-e',"await import('./apps/studio/src/server.ts');await import('./plugins/sdlc/runner/lib/state.cjs')"],{cwd:temp})
fs.writeFileSync(path.join(temp,'.studio-install'),'1.0.0')
if(fs.existsSync(dest))fs.renameSync(dest,backup)
try{fs.renameSync(temp,dest)}catch(error){
  if(fs.existsSync(backup))fs.renameSync(backup,dest)
  throw error
}
console.log('Installed',dest)
if(fs.existsSync(backup))console.log('Backup',backup)
