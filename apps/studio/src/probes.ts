import {spawn,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createInterface} from 'node:readline'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
const exec=promisify(execFile)
const search='mcp__learn__microsoft_docs_search'
export function receipt(text:string){
 try{
  const rows=text.trim().split(/\r?\n/).map(line=>JSON.parse(line))
  const blocks=rows.flatMap(r=>['user','assistant'].includes(r.type)?r.message.content:[])
  const calls=blocks.filter(b=>b.type==='tool_use'),answers=blocks.filter(b=>b.type==='tool_result')
  const c=calls[0],a=answers[0]
  if(calls.length!==1||answers.length!==1||!c.id||c.name!==search||JSON.stringify(c.input)!=='{"query":"TypeScript"}'||a.tool_use_id!==c.id||a.is_error||blocks.indexOf(c)>=blocks.indexOf(a))return false
  const results=JSON.parse(a.content).results
  return rows.some(r=>r.type==='result'&&r.subtype==='success'&&!r.is_error)&&Array.isArray(results)&&results.some(r=>typeof r.title==='string'&&/typescript/i.test(r.title))
 }catch{return false}
}
async function learn(cwd:string){
 const config=JSON.stringify({mcpServers:{learn:{type:'http',url:'https://learn.microsoft.com/api/mcp'}}})
 const {stdout}=await exec('claude',['-p','Call '+search+' once with query exactly "TypeScript" then respond OK.','--strict-mcp-config','--mcp-config',config,'--tools',search,'--allowedTools',search,'--permission-mode','dontAsk','--disable-slash-commands','--no-session-persistence','--max-budget-usd','0.5','--output-format','stream-json','--verbose'],{cwd,windowsHide:true,timeout:60000,maxBuffer:4194304})
 return receipt(stdout)
}
export function jsReceipt(data:any){
 return data?.id===3&&data.jsonrpc==='2.0'&&!data.error&&!data.result?.isError&&data.result?.content?.length===1&&data.result.content[0]?.type==='text'&&data.result.content[0].text==='42'
}
async function nodeProbe(cwd:string){
 const {stdout}=await exec('codex',['mcp','get','node_repl','--json'],{cwd,windowsHide:true,timeout:10000})
 const {transport:t,enabled}=JSON.parse(stdout)
 if(!enabled||t.type!=='stdio'||t.args?.length||!/^C:\\Program Files\\WindowsApps\\OpenAI\.Codex_[\w.]+\\app\\resources\\cua_node\\bin\\node_repl\.exe$/i.test(t.command))return false
 const env={...process.env,NODE_REPL_NODE_PATH:path.join(path.dirname(t.command),'node.exe'),NODE_OPTIONS:'',NODE_PATH:''}
 const child=spawn(t.command,[],{cwd,env,windowsHide:true,stdio:['pipe','pipe','ignore']})
 const lines=createInterface({input:child.stdout})
 const send=(method:string,params:object,id?:number)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
 try{return await new Promise<boolean>(resolve=>{
  const timer=setTimeout(()=>finish(false),25000)
  function finish(ok:boolean){clearTimeout(timer);resolve(ok)}
  child.on('error',()=>finish(false));child.stdin.on('error',()=>finish(false));child.on('close',()=>finish(false))
  let expected=1
  lines.on('line',s=>{
   try{
    const r=JSON.parse(s)
    if(!r.id&&r.method)return
    if(r.id!==expected++||r.error||r.jsonrpc!=='2.0')return finish(false)
    if(r.id===1&&r.result?.capabilities?.tools){
     send('notifications/initialized',{})
     send('tools/list',{},2)
    }else if(r.id===2&&r.result?.tools.some((item:any)=>item.name==='js')){
     send('tools/call',{name:'js',arguments:{code:'nodeRepl.write(6*7)',title:'Checking arithmetic'}},3)
    }else finish(jsReceipt(r))
   }catch{finish(false)}
  })
  send('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'studio-probe',version:'1'}},1)
 })}finally{lines.close();child.stdin.end();await new Promise(resolve=>{child.once('close',resolve);setTimeout(()=>{child.kill();resolve(null)},1500)})}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(process.argv.length!==3||process.argv[2]!=='--verify-public')throw Error('Explicit --verify-public required')
 const rows=await Promise.all(['node_repl','microsoft-learn'].map(async name=>{
  const cwd=mkdtempSync(path.join(tmpdir(),'studio-public-'))
  let verified=false
  try{verified=await (name==='node_repl'?nodeProbe(cwd):learn(cwd))}catch{}finally{try{rmSync(cwd,{recursive:true,force:true,maxRetries:6})}catch{console.error('Temporary folder cleanup deferred')}}
  return {name,verified,at:new Date().toISOString()}
 }))
 console.log(JSON.stringify(rows))
 if(!rows.every(row=>row.verified))process.exitCode=1
}
