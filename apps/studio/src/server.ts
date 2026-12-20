import {observe,readSnapshot} from './observer.ts'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {randomBytes,createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {inspect,plan} from './studio.ts'
import {probe} from './diagnostics.ts'
import {demo} from './demo.ts'
import {control} from './control.ts'

const {clean}=createRequire(import.meta.url)('../../../plugins/sdlc/runner/lib/dashboard.cjs')
const dist=path.resolve(import.meta.dirname,'../dist')
const artifacts:Record<string,string>={analysis:'01-analysis.md',design:'02-design.md',tasks:'02-tasks.json',trace:'trace.json',state:'state.json'}
const slugPattern=/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
function safe(root:string,parts:string[]){
 let p=root
 for(const item of parts){
  if(!slugPattern.test(item)&&item!=='.sdlc') throw Error()
  p=path.join(p,item)
  if(fs.lstatSync(p).isSymbolicLink())throw Error()
 }
 if(fs.realpathSync(p)!==p)throw Error()
 return p
}
function read(file:string){
 const stat=fs.lstatSync(file)
 if(!stat.isFile()||stat.nlink!==1||stat.size>8388608)throw Error()
 const raw=fs.readFileSync(file,'utf8')
 const mask=(s:string)=>s.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,'[masked]').split(/\r?\n/).map(line=>{
  const normal=line.replace(/\s+/g,' ').trim()
  const safe=clean(line,65536)
  return safe===normal?line:safe
 }).join('\n')
 if(file.endsWith('.json')){
  return JSON.stringify(JSON.parse(raw),(key,value)=>{
   if(/password|secret|api[_-]?key|access[_-]?token|authorization/i.test(key))return '[masked]'
   return typeof value==='string'?mask(value):value
  },2)
 }
 return mask(raw)
}
// Retain only the latest snapshot for a slow connection, never a queue.
export function snapshotSink(res:http.ServerResponse){
 let waiting=false,closed=false,latest:any
 function flush(){
  waiting=false
  if(closed||res.destroyed||res.writableEnded)return
  if(res.writableNeedDrain){
   waiting=true
   res.once('drain',flush)
   return
  }
  const value=latest
  latest=undefined
  res.write('event: snapshot\ndata: '+JSON.stringify(value)+'\n\n')
 }
 res.once('close',()=>{closed=true;latest=undefined;res.off('drain',flush)})
 return (value:any)=>{
  if(closed)return
  latest=value
  if(!waiting)flush()
 }
}

export function studio(dir:string,diagnostics=false,enabled=false,storage?:string,initialSlug?:string){
 let busy=false
 const root=fs.realpathSync(dir)
 const supervisor=control(root,enabled,storage)
 if(!fs.statSync(root).isDirectory())throw Error('Invalid workspace')
 let ticket=randomBytes(32).toString('hex')
 const cookie='studio_'+randomBytes(5).toString('hex')+'='+randomBytes(32).toString('hex')
 const clients=new Set<ReturnType<typeof snapshotSink>>()
 let data:any,stop:(()=>void)|undefined
 function publish(value:any){
  data=value
  for(const send of clients)send(data)
 }
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'")
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Referrer-Policy','no-referrer')
  function json(body:unknown,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(body))}
  const host='127.0.0.1:'+req.socket.localPort
  if(req.headers.host!==host||req.headers.origin&&req.headers.origin!=='http://'+host)return json({error:'Forbidden'},403)
  const url=req.url?.split('?')[0]??''
  if(req.method==='POST'&&url==='/session'&&ticket&&req.headers['x-token']===ticket){
   ticket=''
   res.setHeader('Set-Cookie',cookie+'; HttpOnly; SameSite=Strict; Path=/')
   return json({ok:true,initialSlug})
  }
  try{
   if(url==='/'||/^\/assets\/[\w.-]+\.(css|js)$/.test(url)){
    const file=url==='/'?'index.html':url
    res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html; charset=utf-8')
    return res.end(fs.readFileSync(path.join(dist,file)))
   }
   if(!req.headers.cookie?.split('; ').includes(cookie))return json({error:'시작 링크를 다시 열어 주세요.'},401)
   if(url==='/v1/capabilities'&&req.method==='GET')return json({enabled})
   if(enabled&&req.method==='POST'&&url==='/v1/runs'&&req.headers.origin==='http://'+host&&req.headers['x-studio']==='control'){
    let body=''
    req.setEncoding('utf8')
    for await(const chunk of req){body+=chunk;if(body.length>16384)return json({error:'요청 한도 초과'},413)}
    const {slug,request}=JSON.parse(body)
    try{return json(supervisor.create(slug,request))}catch{return json({error:'Git 루트·작업 ID 중복·변경 사항을 확인하세요.'},409)}
   }
   const command=url.match(/^\/v1\/(control|evidence)\/([\w.-]+)$/)
   if(command&&slugPattern.test(command[2])){
    const slug=command[2]
    const docs=()=>{
     const result:Record<string,string>={}
     for(const [key,name] of Object.entries(artifacts)){
      if(key==='state'||fs.existsSync(path.join(root,'.sdlc',slug,name)))result[key]=read(safe(root,['.sdlc',slug,name]))
     }
     return result
    }
    if(req.method==='GET'){
     if(command[1]==='evidence')return json({versions:[{...docs(),id:'current',at:new Date().toISOString()},...supervisor.versions(slug)]})
     return json(supervisor.view(slug,docs()))
    }
    if(enabled&&command[1]==='control'&&req.method==='POST'&&req.headers.origin==='http://'+host&&req.headers['x-studio']==='control'){
     let text=''
     req.setEncoding('utf8')
     for await(const chunk of req){text+=chunk;if(text.length>65536)return json({error:'요청 한도 초과'},413)}
     try{return json(await supervisor.apply(slug,JSON.parse(text),docs))}
     catch(e:any){return json({error:e.code?'로컬 상태 확인 필요':clean(e.message,180)},409)}
    }
    return json({error:'제어 비활성'},403)
   }
   if(diagnostics&&req.method==='POST'&&url==='/v1/diagnostics'&&req.headers.origin==='http://'+host&&req.headers['x-check']==='hosts'){
    if(busy)return json({error:'검사 중'},409)
    busy=true
    try{return json(await Promise.all([probe('claude'),probe('codex')]))}finally{busy=false}
   }
   if(req.method!=='GET')return json({error:'Read only'},405)
   if(url==='/v1/events'){
    res.setHeader('Content-Type','text/event-stream')
    res.writeHead(200)
    const send=snapshotSink(res)
    clients.add(send)
    if(data)send(data)
    if(!stop)stop=observe(root,publish)
    res.on('close',()=>{clients.delete(send);if(!clients.size){stop?.();stop=undefined;data=undefined}})
    return
   }
   if(url==='/v1/runs'){return json(data??{...readSnapshot(root),freshness:"live",apiVersion:1})}
   if(url==='/v1/workspace')return json({...inspect(root),diagnostics,workspaceId:createHash('sha256').update(root).digest('hex')})
   const m=url.match(/^\/v1\/runs\/([^/]+)\/(?:artifacts\/([a-z]+)|inspect)$/)
   if(m&&slugPattern.test(m[1])){
    const base=['.sdlc',m[1]]
    if(!m[2])return json(plan(root,m[1],JSON.parse(read(safe(root,[...base,'state.json'])))))
    if(Object.hasOwn(artifacts,m[2]))return json({text:read(safe(root,[...base,artifacts[m[2]]]))})
   }
  }catch{return json({error:'파일이 없거나 안전하게 읽을 수 없습니다.'},422)}
  json({error:'Not found'},404)
 })
 server.on('close',()=>{stop?.();supervisor.close()})
 return {server,ticket}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const {server,ticket}=studio(process.argv[2]==='--demo'?demo():process.argv[2]||process.cwd(),process.argv.includes('--diagnostics'),process.argv.includes('--control')&&process.argv[2]!=='--demo')
 process.on('SIGINT',()=>process.exit())
 const port=Number(process.argv.find(arg=>arg.startsWith('--port='))?.slice(7)||0)
 if(port!==0&&(!Number.isInteger(port)||port<1024||port>65535))throw Error('Invalid local port')
 server.listen(port,'127.0.0.1',()=>{
  const addr=server.address() as {port:number}
  console.log('http://127.0.0.1:'+addr.port+'/#'+ticket)
 })
}
