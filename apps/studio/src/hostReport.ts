import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'

export function hostReport(home=os.homedir()){
 const repo=path.resolve(import.meta.dirname,'../../..')
 function read(file:string){
  const stat=fs.lstatSync(file)
  if(!stat.isFile()||stat.size>1024*1024||stat.nlink!==1)throw Error('Invalid manifest')
  return JSON.parse(fs.readFileSync(file,'utf8'))
 }
 const plugins=read(path.join(repo,'.claude-plugin','marketplace.json')).plugins
 const supported=new Set(read(path.join(repo,'.agents/plugins/marketplace.json')).plugins.map((p:any)=>p.name))
 return plugins.map(({name}:any)=>{
  if(!/^[a-z0-9-]+$/.test(name))throw Error('Invalid plugin')
  const source=path.join(repo,'plugins',name)
  const expected=read(path.join(source,'.claude-plugin','plugin.json')).version
  function installed(host:string){
   if(host==='codex'&&!supported.has(name))return '전용 기능'
   const root=path.join(home,'.'+host,'plugins','cache','acx-studio',name)
   try{
    const builds=fs.readdirSync(root).filter(v=>/^\d+\.\d+\.\d+$/.test(v))
    if(!builds.includes(expected))return builds.length?'다른 버전 '+builds.join(', '):'확인 필요'
    const folder=path.join(root,expected)
    if(path.relative(folder,fs.realpathSync(folder)))return '경로 확인 필요'
    if(read(path.join(folder,'.'+host+'-plugin','plugin.json')).version!==expected)return '버전 불일치'
    return expected
   }catch{return '미확인'}
  }
  return {name,expected,claude:installed('claude'),codex:installed('codex')}
 })
}
