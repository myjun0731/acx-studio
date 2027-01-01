import {execFileSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {createCipheriv,createDecipheriv,randomBytes,scryptSync} from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import {jobFile} from './jobStore.ts'
import {audience} from './customer8.ts'
const names=['studio.sqlite','analysis.sqlite','assistant.sqlite']
function inspect(file:string){
 const stat=fs.lstatSync(file)
 if(!stat.isFile()||stat.nlink!==1||stat.size>32000000||stat.size===0)throw Error('저장소 크기 또는 링크 확인')
 for(const suffix of ['-wal','-shm','-journal'])if(fs.lstatSync(file+suffix,{throwIfNoEntry:false}))throw Error('저장소 종료 후 재시도')
 const db=new DatabaseSync(file,{readOnly:true})
 try{
  if(db.prepare('PRAGMA quick_check').get()?.quick_check!=='ok')throw Error('손상된 저장소')
  const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t=>String(t.name))
  const count=(name:string,where:string)=>tables.includes(name)?Number(db.prepare('SELECT COUNT(*) AS n FROM '+name+' WHERE '+where).get()?.n):0
  return {bytes:stat.size,tables:tables.length,unknown:count('jobs',"status IN ('unknown','pending','interrupted8')"),leases:count('leases','1'),unconfirmed:count('steps8',"state IN ('inflight','unknown')"),received:count('steps8',"state='received'")}
 }finally{db.close()}
}
export function audit8(base:string){
 return names.filter(n=>fs.existsSync(path.join(base,n))).map(name=>({name,...inspect(path.join(base,name))}))
}
export function dashboard8(root:string){return audit8(path.dirname(jobFile(root,false)))}
function key(pass:string,salt:Buffer){
 if(pass.trim().length<20)throw Error('복구 암호 20자 이상 필요')
 return scryptSync(pass,salt,32,{N:32768,maxmem:64*1024*1024})
}
export function snapshot8(base:string,scope:string,pass:string){
 const items=audit8(base)
 if(!items.length||items.some(r=>r.leases||r.unconfirmed||r.unknown))throw Error('원장 확인 또는 실행 종료 필요')
 const files=items.map(({name})=>{
  const file=path.join(base,name),before=fs.statSync(file,{bigint:true})
  const bytes=fs.readFileSync(file)
  if(before.mtimeNs!==fs.statSync(file,{bigint:true}).mtimeNs||inspect(file).bytes!==bytes.length)throw Error('백업 중 변경')
  return [name,bytes.toString('base64')]
 })
 const salt=randomBytes(16),iv=randomBytes(12)
 const cipher=createCipheriv('aes-256-gcm',key(pass,salt),iv)
 cipher.setAAD(Buffer.from('studio8:'+scope))
 const body=Buffer.concat([cipher.update(JSON.stringify(files)),cipher.final()])
 return Buffer.concat([salt,iv,cipher.getAuthTag(),body])
}
function restrictedFolder(folder:string){
 if(process.platform!=='win32')return
 const bin=(name:string)=>path.join(process.env.SystemRoot!,'System32',name+'.exe')
 const user=execFileSync(bin('whoami'),['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true}).match(/S-1-[0-9-]+/i)?.[0]
 if(!user)throw Error('소유자 확인 실패')
 execFileSync(bin('icacls'),[folder,'/inheritance:r','/grant:r','*'+user+':(OI)(CI)F'],{windowsHide:true,stdio:'pipe'})
}
export function private8(dest:string,write:(dir:string)=>void){
 const full=path.resolve(dest),parent=path.dirname(full)
 if(path.relative(parent,fs.realpathSync(parent))||fs.lstatSync(full,{throwIfNoEntry:false}))throw Error('새 전용 폴더 필요')
 const temp=fs.mkdtempSync(path.join(parent,'.acx-stage8-'))
 try{
  restrictedFolder(temp)
  write(temp)
  if(fs.lstatSync(full,{throwIfNoEntry:false}))throw Error('대상 경로 변경')
  fs.renameSync(temp,full)
 }catch(error){
  if(path.dirname(temp)===parent&&path.basename(temp).startsWith('.acx-stage8-')&&fs.lstatSync(temp).isDirectory()&&!path.relative(temp,fs.realpathSync(temp)))fs.rmSync(temp,{recursive:true,maxRetries:4})
  throw error
 }
}
export function stage8(value:Buffer,scope:string,pass:string,dest:string){
 if(value.length>130000000||value.length<45)throw Error('백업 크기 확인')
 const decipher=createDecipheriv('aes-256-gcm',key(pass,value.subarray(0,16)),value.subarray(16,28))
 decipher.setAAD(Buffer.from('studio8:'+scope))
 decipher.setAuthTag(value.subarray(28,44))
 const files=JSON.parse(Buffer.concat([decipher.update(value.subarray(44)),decipher.final()]).toString())
 if(!Array.isArray(files)||!files.length||files.length>3||files.some(([name,data])=>!names.includes(name)||typeof data!=='string'))throw Error('백업 형식 오류')
 private8(dest,dir=>{
  for(const [name,data] of files)fs.writeFileSync(path.join(dir,name),Buffer.from(data,'base64'),{flag:'wx',mode:0o600})
  if(audit8(dir).length!==files.length)throw Error('사본 개수 불일치')
 })
 return audit8(dest)
}
export function recoveryScope(root:string){return JSON.stringify([root,audience(root)])}
