import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import path from 'node:path'
import os from 'node:os'
export function parse(host:string,text:string){
 if(host==='codex'){
  return JSON.parse(text).map(({name,enabled}:{name:string,enabled:boolean})=>({host,name,status:enabled?'등록됨 · 연결 미검사':'비활성'}))
 }
 return text.split(/\r?\n/).flatMap(line=>{
  const m=line.match(/^(.{1,128}?):\s+.* - (.*)$/)
  if(!m)return []
  const label=m[2]
  const status=/Needs authentication/i.test(label)?'인증 필요':/Not configured/i.test(label)?'미설정':/Failed/i.test(label)?'실패':/Connected/.test(label)?'연결됨': '확인 필요'
  return [{host,name:m[1],status}]
 })
}
export async function probe(host:'codex'|'claude'){
 const args=host==='codex'?['mcp','list','--json']:['mcp','list']
 const start=Date.now()
 try{
  const {stdout}=await promisify(execFile)(host,args,{cwd:path.resolve(os.homedir()),windowsHide:true,timeout:60000,maxBuffer:2097152})
  const servers=parse(host,stdout).filter((s:{name:string})=>typeof s.name==='string'&&/^[\p{L}\d .:_-]{1,128}$/u.test(s.name))
  return {host,servers,ms:Date.now()-start,checkedAt:new Date().toISOString(),toolVerified:null}
 }catch(e:any){return {host,servers:[],error:e.killed?'시간 초과':'호스트 조회 불가',toolVerified:null}}
}
