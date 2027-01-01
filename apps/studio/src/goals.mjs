import fs from 'node:fs'
import {bridge,revision8} from './bridge8.ts'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {jobFile} from './jobStore.ts'
import {readSnapshot} from './observer.ts'
import {inspect,execute} from './goal7.ts'

const root=fs.realpathSync(process.cwd())
const [file,token]=process.argv.slice(2)
let runs=readSnapshot(root).runs
function read(slug){
 const r=runs.find(x=>x.slug===slug)
 if(!r?.revision||!r.stage||r.problems.length)throw Error('작업 상태 확인 필요')
 return {revision:revision8(r),stage:r.stage,failures:r.failedSteps,evidence:!!r.documents.trace}
}
if(file==='--draft'){
 const revision=read(token).revision
 const plan={schema:'studio.goal/1',id:randomUUID(),goal:'진행 단계와 실패 및 추적 기록 점검',level:0,until:Date.now()+3600000,cap:3,replans:0,
 batches:[['stage','failures','evidence'].map(check=>({id:check,check,slug:token,revision,after:check==='stage'?[]:['stage']}))]}
 inspect(plan,root)
 console.log(JSON.stringify(plan))
}else{
 const plan=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''))
 const approval=inspect(plan,root)
 if(!token)console.log(JSON.stringify({plan,approval,calls:0,cost:0},null,2))
 else{
  if(token!==approval)throw Error('재승인 필요')
  if(!process.stdin.isTTY)throw Error('직접 승인 필요')
  const {createInterface}=await import('node:readline/promises')
  const tty=createInterface({input:process.stdin,output:process.stderr})
  try{
   console.error(JSON.stringify(plan,null,2))
   if(await tty.question('로컬 점검 승인 (YES) ')!=='YES')throw Error('취소')
  }finally{tty.close()}
  runs=readSnapshot(root).runs
  const db=new DatabaseSync(jobFile(root,true))
  try{
   const result=execute(db,plan,root,token,read)
   const [slug,format]=process.argv.slice(4)
   console.log(JSON.stringify(slug?bridge(plan,result,slug,format):result))
  }finally{db.close()}
 }
}
