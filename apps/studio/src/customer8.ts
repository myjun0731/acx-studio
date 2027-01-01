import path from 'node:path'
import fs from 'node:fs'
import {createHash} from 'node:crypto'
export function audience(root:string,map=process.env.ACX_CUSTOMER_ROOTS){
 if(map===undefined)return ''
 const lookup=JSON.parse(map)
 if(!lookup||typeof lookup!=='object'||Array.isArray(lookup))throw Error('고객 범위 오류')
 const entries=Object.entries(lookup)
 const owner=lookup[path.resolve(root)]
 if(typeof owner!=='string'||!owner.trim())throw Error('등록되지 않은 고객 경로')
 for(const [a,value] of entries){
  if(!path.isAbsolute(a)||path.resolve(a)!==a||typeof value!=='string'||!value.trim())throw Error('잘못된 고객 연결')
  for(const [b,other] of entries){
   const rel=path.relative(a,b)
   if(value!==other&&(!rel||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep))))throw Error('중첩된 고객 경로')
  }
 }
 return createHash('sha256').update(JSON.stringify([owner,root])).digest('hex')
}
export function pin8(root:string,folder:string,write:boolean,map=process.env.ACX_CUSTOMER_ROOTS){
 const scope=audience(root,map)
 const file=path.join(folder,'customer8.id')
 if(scope&&write&&!fs.existsSync(file)){
  if(path.relative(folder,fs.realpathSync(folder)))throw Error('연결된 저장소')
  if(fs.readdirSync(folder).some(s=>s.endsWith('.sqlite'))&&process.env.ACX_ADOPT_SCOPE!==scope)throw Error('기존 저장소 소유자 확인 필요 '+scope)
  try{fs.writeFileSync(file,scope,{mode:0o600,flag:'wx'})}catch(e:any){if(e.code!=='EEXIST')throw e}
 }
 const stat=fs.lstatSync(file,{throwIfNoEntry:false})
 if(stat&&(!stat.isFile()||stat.nlink!==1||stat.size!==64||fs.readFileSync(file,'utf8')!==scope))throw Error('고객 범위 변경 차단')
 if(scope&&!stat&&fs.existsSync(folder)&&fs.readdirSync(folder).some(s=>s.endsWith('.sqlite')))throw Error('기존 저장소 소유자 확인 필요 '+scope)
 return scope
}
