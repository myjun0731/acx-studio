// One-shot local LSP client for trusted projects. Parent enforces time and process-tree limits.
import {spawn} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import {editorFiles} from './editor.ts'

const root=fs.realpathSync('.')
const cli=path.resolve('node_modules/typescript-language-server/lib/cli.mjs')
if(fs.realpathSync(cli)!==cli)throw Error('Unexpected language server path')
const files=editorFiles(root).files.filter(f=>/\.tsx?$/.test(f)).slice(0,10)
if(!files.length)throw Error('No tracked TypeScript sources')
const docs=new Map(files.map(file=>[pathToFileURL(path.resolve(file)).href,file]))
const server=spawn(process.execPath,[cli,'--stdio'],{windowsHide:true,stdio:['pipe','pipe','ignore']})
let buffer=Buffer.alloc(0), done=false
const send=msg=>{
 const body=JSON.stringify({jsonrpc:'2.0',...msg})
 server.stdin.write('Content-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body)
}
const finish=code=>{
 if(done)return
 done=true
 process.exitCode=code
 clearTimeout(timer)
 server.stdin.end()
 server.kill()
}
const timer=setTimeout(()=>finish(2),45000)
server.on('exit',()=>finish(2))
server.stdin.on('error',()=>finish(2))
let failed=false
function receive(m){
 if(m.method&&m.id!=null)return send({id:m.id,result:m.method==='workspace/configuration'?m.params.items.map(()=>({})):null})
 if(m.error)return finish(2)
 if(m.id===1){
  send({method:'initialized',params:{}})
  for(const [uri,file] of docs){
   const text=fs.readFileSync(file,'utf8')
   send({method:'textDocument/didOpen',params:{textDocument:{uri,languageId:file.endsWith('tsx')?'typescriptreact':'typescript',version:1,text}}})
  }
 }
 if(m.method==='textDocument/publishDiagnostics'){
  const uri=[...docs.keys()].find(key=>path.relative(fileURLToPath(key),fileURLToPath(m.params.uri))==='')
  if(!uri)return
  const file=docs.get(uri)
  docs.delete(uri)
  for(const d of m.params.diagnostics){
   const {line,character}=d.range.start
   if(d.severity===1)failed=true
   console.log(file+'('+(line+1)+','+(character+1)+'): '+(d.severity===1?'error':'warning')+' TS'+(Number(d.code)||0)+': '+d.message.replace(/[\r\n]/g,' '))
  }
  if(!docs.size)send({id:2,method:'shutdown',params:null})
 }
 if(m.id===2){send({method:'exit'});finish(failed?1:0)}
}
server.stdout.on('data',chunk=>{
 buffer=Buffer.concat([buffer,chunk])
 if(buffer.length>4194304)return finish(2)
 while(!done){
  const end=buffer.indexOf('\r\n\r\n')
  if(end<0)return
  const n=Number(/Content-Length: *(\d+)/i.exec(buffer.subarray(0,end).toString())?.[1])
  if(!n)return finish(2)
  if(buffer.length<end+4+n)return
  try{receive(JSON.parse(buffer.subarray(end+4,end+4+n).toString()))}catch{return finish(2)}
  buffer=buffer.subarray(end+4+n)
 }
})
send({id:1,method:'initialize',params:{processId:process.pid,rootUri:pathToFileURL(root).href,capabilities:{textDocument:{publishDiagnostics:{}}}}})
