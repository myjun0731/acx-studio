import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'

const max=256*1024
const extension=/\.(?:[mc]?[jt]sx?|py|java|kt|go|rs|c|cpp|h|cs|swift|rb|php|scala|vue|svelte|html|css|scss|md)$/i
const privatePart=/(?:^\.|^node_modules$|^vendor$|^dist$|^build$|secret|passwd|password|credential|private|config|token|\.env\b|^env\.|settings|^agents\.md$|^claude\.md$)/i
function check(ok:unknown):asserts ok{if(!ok)throw Error('Editor unavailable')}
/** True when any path segment looks private (dotfiles, secrets, configs, vendored or build output). */
export function privatePath(name:string){return name.split('/').some(p=>privatePart.test(p))}
function git(root:string,args:string[],limit=4194304){
 return execFileSync('git',['-c','core.fsmonitor=false','-C',root,...args],{maxBuffer:limit,timeout:4000,windowsHide:true,stdio:['ignore','pipe','pipe']})
}
function allowed(name:string){
 const parts=name.split('/')
 return name.length<=240&&parts.length<=24&&extension.test(name)&&parts.every(p=>/^[\p{L}\p{N}_@+(). -]+$/u.test(p)&&!/[. ]$/.test(p)&&!privatePart.test(p))
}
function inventory(root:string){
 check(!git(root,['rev-parse','--show-prefix']).toString().trim())
 const indexed=new Set<string>()
 for(const row of git(root,['ls-files','--stage','-z']).toString().split('\0')){
  const m=/^100(?:644|755) [0-9a-f]+ 0\t(.+)$/.exec(row)
  if(m&&allowed(m[1]))indexed.add(m[1])
 }
 const blobs=new Map<string,string>()
 for(const row of git(root,['ls-tree','-r','-z','HEAD']).toString().split('\0')){
  const m=/^100(?:644|755) blob ([0-9a-f]+)\t(.+)$/.exec(row)
  if(m&&indexed.has(m[2]))blobs.set(m[2],m[1])
 }
 return blobs
}
function locate(root:string,name:string){
 let file=root
 for(const part of name.split('/')){
  file=path.join(file,part)
  check(!fs.lstatSync(file).isSymbolicLink())
 }
 const stat=fs.lstatSync(file)
 check(stat.isFile()&&stat.nlink===1&&stat.size<=max&&fs.realpathSync(file)===file)
 return {file,stat}
}
function decode(bytes:Buffer){
 check(bytes.length<=max&&!bytes.includes(0))
 return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
}
export function editorFiles(root:string){
 const files:string[]=[]
 let checked=0
 for(const name of inventory(root).keys()){
  if(++checked>1000||files.length>=500)break
  try{locate(root,name);files.push(name)}catch{continue}
 }
 return {files}
}
function document(root:string,name:string){
 const blob=inventory(root).get(name)
 check(blob)
 const {file,stat}=locate(root,name)
 const base=decode(git(root,['cat-file','blob',blob],max))
 const text=decode(fs.readFileSync(file))
 const revision=createHash('sha256').update(JSON.stringify([name,blob,stat.mode,text])).digest('hex')
 return {file,stat,doc:{path:name,text,base,revision}}
}
export function edit(root:string,input:unknown,write:boolean){
 check(input&&typeof input==='object'&&'path' in input&&typeof input.path==='string'&&allowed(input.path))
 const name=input.path
 const {file,stat,doc}=document(root,name)
 if(!write)return doc
 const unusual=(s:string)=>/\r(?!\n)/.test(s)||(s.includes('\r\n')&&/(^|[^\r])\n/.test(s))
 check(!unusual(doc.text))
 check('revision' in input&&input.revision===doc.revision&&'text' in input&&typeof input.text==='string')
 check(!unusual(input.text))
 check((stat.mode&0o200)!==0&&decode(Buffer.from(input.text))===input.text)
 if(input.text===doc.text)return doc
 const temp=path.join(path.dirname(file),'.studio-'+randomUUID())
 const fd=fs.openSync(temp,'wx',0o600)
 try{
  try{
   fs.writeFileSync(fd,input.text)
   fs.fchmodSync(fd,stat.mode&0o777)
   fs.fsyncSync(fd)
  }finally{fs.closeSync(fd)}
  // Revalidate tracked identity and working bytes immediately before replacement.
  const current=document(root,name)
  check(current.doc.revision===doc.revision&&current.stat.ino===stat.ino)
  fs.renameSync(temp,file)
 }catch(error){
  fs.rmSync(temp,{force:true})
  throw error
 }
 return document(root,name).doc
}
