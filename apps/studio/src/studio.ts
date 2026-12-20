import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const {summarize}=require('../../../plugins/sdlc/runner/lib/usage.cjs')
const ledger=require('../../../plugins/sdlc/runner/lib/ledger.cjs')
const {clean}=require('../../../plugins/sdlc/runner/lib/dashboard.cjs')
const plugins=path.resolve(import.meta.dirname,'../../../plugins')
function files(dir:string){
 try{return fs.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>d.name)}catch{return []}
}
export function inspect(root:string){
 const skills=[]
 for(const plugin of files(plugins)){
  const base=path.join(plugins,plugin,'skills')
  for(const name of files(base)){
   const file=path.join(base,name,'SKILL.md')
   if(!fs.existsSync(file))continue
   const text=fs.readFileSync(file,'utf8').slice(0,4096)
   skills.push({name:plugin+':'+name,description:clean(text.match(/^description:\s*(.*)$/m)?.[1],220),hosts:text.match(/hosts:\s*\[(.*?)\]/)?.[1].split(',').map(h=>h.trim())||[]})
  }
 }
 const mcp:string[]=[]
 let status='missing'
 const file=path.join(root,'.mcp.json')
 if(fs.existsSync(file)){
  status='unreadable'
  try{
   const stat=fs.lstatSync(file)
   if(stat.isFile()&&stat.size<1048576&&stat.nlink===1){
    const config=JSON.parse(fs.readFileSync(file,'utf8'))
    mcp.push(...Object.keys(config.mcpServers||{}).map(k=>clean(k)))
    status='registered'
   }
  }catch{}
 }
 return {skills,mcp,status}
}
export function plan(root:string,slug:string,state:any){
 let profile=null
 try{
  const file=ledger.file(root), stat=fs.lstatSync(file)
  if(stat.isFile()&&stat.size<=8388608&&stat.nlink===1){
   const rows=ledger.rows(root)
   const times=new Map<string,number>()
   for(const {done} of ledger.calls(rows,slug).values()){
    if(!done||!Number.isFinite(done.durationMs))continue
    const key=JSON.stringify([done.adapter,done.step])
    times.set(key,(times.get(key)||0)+done.durationMs)
   }
   if(!rows.some((r:any)=>r.broken))profile=ledger.usage(rows,slug).map((g:any)=>({...g,step:clean(g.step),adapter:clean(g.adapter),elapsedMs:times.get(JSON.stringify([g.adapter,g.step]))||0}))
  }
 }catch{}
 const history=Array.isArray(state.history)?state.history.filter((h:any)=>h&&typeof h==='object'):[]
 return {slug,stage:state.stage,history:history.map((h:any)=>({at:clean(h.at),type:clean(h.type),step:clean(h.step||h.stage),status:clean(h.status),host:clean(h.host),gate:clean(h.gate),transition:clean(h.transition)})),usage:{profile,skills:summarize(history)}}
}
