import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'

// Existing stores retain user_version 0. No schema migration in 4.0.
// Publish a separate, consistent snapshot before any retention DELETE.
export function preserveStore(base:string,db:DatabaseSync){
 if(db.prepare('PRAGMA user_version').get()?.user_version!==0)throw Error('Unknown Studio store version')
 const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()
 if(!tables.length)return
 const expected:Record<string,string>={
  runs:'slug,plan,paused',events:'seq,slug,at,action,status,detail',
  receipts:'id,slug,digest,status',leases:'slug,id,pid',versions:'id,slug,at,body'
 }
 for(const {name} of tables){
  const key=String(name)
  if(!Object.hasOwn(expected,key)||db.prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid').all(key).map(c=>c.name).join(',')!==expected[key])
   throw Error('Unexpected Studio table layout')
 }
 const folder=path.join(base,'before-4')
 const dest=path.join(folder,'copy.sqlite')
 function check(file:string){
  const stat=fs.lstatSync(file)
  if(!stat.isFile()||stat.nlink!==1||!stat.size)throw Error('Invalid Studio backup')
  const saved=new DatabaseSync(file,{readOnly:true})
  try{
   if(saved.prepare('PRAGMA quick_check').get()?.quick_check!=='ok'||
     !saved.prepare("SELECT name FROM sqlite_master WHERE name='receipts'").get())
    throw Error('Damaged Studio backup')
  }finally{saved.close()}
 }
 const marker=path.join(folder,'studio-4.json')
 if(fs.lstatSync(folder,{throwIfNoEntry:false})?.isDirectory()&&fs.existsSync(marker)){
  // Published only after a successful check. Never reopen an old backup for normal startup.
  try{
   const meta=fs.lstatSync(marker)
   if(!meta.isFile()||meta.size>512)throw Error()
   const {created,size,mtime}=JSON.parse(fs.readFileSync(marker,'utf8'))
   if(!Number.isSafeInteger(created)||!Number.isSafeInteger(size)||!Number.isFinite(mtime))throw Error()
   const stat=fs.lstatSync(dest,{throwIfNoEntry:false})
   if(!stat)return // manual or scheduled expiry
   if(!stat.isFile()||stat.nlink!==1||stat.size!==size||stat.mtimeMs!==mtime)throw Error()
   if(Date.now()-created>=30*86400000)fs.unlinkSync(dest)
  }catch{console.warn('Studio backup needs manual inspection. Original store unaffected.')}
  return
 }
 if(fs.existsSync(folder)){
  if(!fs.lstatSync(folder).isDirectory())throw Error('Invalid backup folder')
  check(dest)
  return
 }
 const temp=fs.mkdtempSync(path.join(base,'snapshot-'))
 const file=path.join(temp,'copy.sqlite')
 try{
  db.prepare('VACUUM INTO ?').run(file)
  fs.chmodSync(file,0o600)
  check(file)
  const {size,mtimeMs}=fs.statSync(file)
  fs.writeFileSync(path.join(temp,'studio-4.json'),JSON.stringify({created:Date.now(),size,mtime:mtimeMs}),{flag:'wx',mode:0o600})
  // A second starter cannot replace a populated backup directory.
  try{fs.renameSync(temp,folder)}catch(error){
   if(!fs.existsSync(dest)||!fs.lstatSync(folder).isDirectory())throw error
  }
 }finally{
  if(fs.existsSync(file))fs.unlinkSync(file)
  if(fs.existsSync(temp)){
   const stamp=path.join(temp,'studio-4.json')
   if(fs.existsSync(stamp))fs.unlinkSync(stamp)
   fs.rmdirSync(temp)
  }
 }
 check(dest)
}
