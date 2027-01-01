import fs from 'node:fs'
import path from 'node:path'
import {jobFile} from './jobStore.ts'
import {private8,recoveryScope,audit8,snapshot8,stage8} from './recovery8.ts'
const root=fs.realpathSync(process.cwd()),scope=recoveryScope(root)
const [action,file,dest]=process.argv.slice(2)
const pass=process.env.ACX_RECOVERY_PASSWORD??''
if(action==='audit')console.log(audit8(path.dirname(jobFile(root,false))))
else if(action==='backup'){
 const bytes=snapshot8(path.dirname(jobFile(root,false)),scope,pass)
 private8(file,dir=>fs.writeFileSync(path.join(dir,'backup.acx8'),bytes,{mode:0o600,flag:'wx'}))
 console.log('암호화 사본 저장 · 기존 파일 변경 없음')
}else if(action==='stage'){
 if(fs.statSync(file).size>130000000)throw Error('백업 크기 확인')
 console.log(stage8(fs.readFileSync(file),scope,pass,dest))
}else throw Error('audit | backup <new directory> | stage <file> <new private directory>')
