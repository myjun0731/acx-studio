import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'

// Run only from a trusted, extracted release.
if(Number(process.versions.node.split('.')[0])<24) throw Error('Node.js 24+ required')
const source=path.resolve(import.meta.dirname,'../..')
const parent=path.join(os.homedir(),'.local/share/acx-studio')
const version=JSON.parse(fs.readFileSync(path.join(import.meta.dirname,'package.json'),'utf8')).version
if(!/^\d+\.\d+\.\d+$/.test(version))throw Error('Invalid Studio version')
const dest=path.join(parent,version)
if(fs.existsSync(dest)&&(!fs.existsSync(path.join(dest,'.studio-install'))||fs.lstatSync(dest).isSymbolicLink()))
  throw Error('Existing unmanaged installation: '+dest)
fs.mkdirSync(parent,{recursive:true})
const temp=fs.mkdtempSync(path.join(parent,'stage-'))
const backup=path.join(parent,'previous-'+randomUUID())
for(const item of ['apps/studio/host_setup.py','apps/studio/wiki_first.py','apps/studio/remote.mjs','apps/studio/launch.mjs','apps/studio/package.json','apps/studio/src','apps/studio/dist','plugins','schemas','acx.config.json','.claude-plugin/marketplace.json','.agents/plugins/marketplace.json']){
  fs.cpSync(path.join(source,item),path.join(temp,item),{recursive:true,filter:p=>{
    if(['node_modules','__pycache__','.git'].includes(path.basename(p)))return false
    if(fs.lstatSync(p).isSymbolicLink())throw Error('Unexpected link: '+p)
    return true
  }})
}
fs.accessSync(path.join(temp,'apps/studio/dist/index.html'))
execFileSync(process.execPath,['--input-type=module','-e',"await import('./apps/studio/src/server.ts');const {default:api}=await import('./plugins/sdlc/runner/api.cjs');if(api.version!==1||api.stages.at(-1)!=='done')throw Error('Incompatible runner')"],{cwd:temp})
fs.writeFileSync(path.join(temp,'.studio-install'),version)
async function rename(from,to){
  for(let i=0;;i++){
    try{return fs.renameSync(from,to)}catch(e){
      if(i>=6||!['EBUSY','EPERM','EACCES'].includes(e.code))throw e
      await new Promise(resolve=>setTimeout(resolve,100*(i+1)))
    }
  }
}
if(fs.existsSync(dest))await rename(dest,backup)
try{await rename(temp,dest)}catch(error){
  if(fs.existsSync(backup))await rename(backup,dest)
  throw error
}
console.log('Installed',dest)
if(fs.existsSync(backup))console.log('Backup',backup)
