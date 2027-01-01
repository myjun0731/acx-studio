import {DatabaseSync} from 'node:sqlite'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import path from 'node:path'
import {jobFile} from './jobStore.ts'

// Only browser-sealed payloads reach this boundary. No password is sent to the server.
export function protect(value:string,open:boolean){
 if(process.platform!=='win32')throw Error('OS key store unavailable')
 const command=`$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${open?'Unprotect':'Protect'}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))`
 return execFileSync(path.join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',command],{input:value,encoding:'utf8',windowsHide:true,timeout:8000,stdio:['pipe','pipe','ignore']}).trim()
}

export function exchange(db:DatabaseSync,scope:string,request:any,codec=protect){
 const {action,version,body,until}=request
 if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(scope))throw Error('Invalid task')
 db.exec('CREATE TABLE IF NOT EXISTS vault7(task TEXT PRIMARY KEY,version TEXT,body TEXT,until INTEGER)')
 db.exec('BEGIN IMMEDIATE')
 try{
  const now=Date.now()
  db.prepare('DELETE FROM vault7 WHERE until<=?').run(now)
  const row=db.prepare('SELECT * FROM vault7 WHERE task=?').get(scope)
  if(action==='read'){
   const result=row?{version:row.version,body:codec(String(row.body),true)}:{version:null}
   db.exec('COMMIT')
   return result
  }
  if((row?.version??null)!==version)throw Error('Conflict')
  let next=null
  if(action==='save'){
   if(typeof body!=='string'||body.length<60||body.length>90000||!/^[A-Za-z0-9+/]+={0,2}$/.test(body)||!Number.isSafeInteger(until)||until<=now||until>now+90*86400000)throw Error('Invalid payload')
   next=randomUUID()
   db.prepare('INSERT OR REPLACE INTO vault7 VALUES(?,?,?,?)').run(scope,next,codec(body,false),until)
  }else if(action==='remove')db.prepare('DELETE FROM vault7 WHERE task=?').run(scope)
  else throw Error('Invalid action')
  db.exec('COMMIT')
  return {version:next}
 }catch(e){db.exec('ROLLBACK');throw e}
}
export function memoryExchange(root:string,request:any){
 const db=new DatabaseSync(jobFile(root,true))
 try{return exchange(db,request.task,request)}finally{db.close()}
}
