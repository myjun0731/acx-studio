import {spawn,spawnSync} from 'node:child_process'
import path from 'node:path'
import {createRequire} from 'node:module'
export const api=createRequire(import.meta.url)('../../../plugins/sdlc/runner/api.cjs')
if(api.version!==1)throw Error('Studio requires runner API v1')

// Only fixed messages cross the HTTP boundary. Runner stderr can contain local paths.
export class RunnerFailure extends Error {
 kind:string
 pid:number
 constructor(kind:string,message:string,pid=0){super(message);this.kind=kind;this.pid=pid}
}
export function decode(status:number|null,out:string,command:string){
 if(status===api.exit.refused)throw new RunnerFailure('refused','실행 거절 · 입력, 승인 상태와 정책을 확인하세요')
 if(status!==0&&status!==3)throw new RunnerFailure('failed','실행 오류 · 마지막 기록과 복구 상태를 확인하세요')
 if(status===3&&!out.trim()&&command==='run')return {waiting:'session'}
 
 let data
 try{data=JSON.parse(out)}catch{}
 if(status===3&&data&&typeof data==='object'&&!Array.isArray(data)&&command!=='next'&&data.ok!==false&&(data.waiting||data.next?.call))return {...data,waiting:data.waiting||(data.next?.call==='approve'?'user':'session')}
 if(!data||typeof data!=='object'||Array.isArray(data)||
    (command==='next'?typeof data.call!=='string'&&typeof data.next?.call!=='string':command==='recovery'?data.schema!=='acx.sdlc.recovery/1':data.ok!==true))
  throw new RunnerFailure('invalid','응답 형식 오류 · 결과 확인 필요')
 if(status===3&&!data.waiting&&command!=='next')return {...data,waiting:data.next?.call==='approve'?'user':'session'}
 return data
}
export function invokeRunner(root:string,args:string[],timeout=300000){
 return new Promise<any>((resolve,reject)=>{
  const windows=process.platform==='win32'
  const child=spawn(process.execPath,[api.cli,...args,'--repo',root,'--json'],
   {cwd:root,windowsHide:true,detached:!windows,stdio:['ignore','pipe','ignore']})
  const buffers:Buffer[]=[]
  let bytes=0, stopped=false
  const stop=(kind:string)=>{
   if(stopped)return
   stopped=true
   clearTimeout(timer)
   const pid=child.pid
   if(pid&&child.exitCode===null&&child.signalCode===null){
    if(windows){
     // Never target an image name or a PID supplied by a project.
     spawnSync(path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),
      ['/PID',String(pid),'/T','/F'],{windowsHide:true,timeout:5000,stdio:'ignore'})
    }else{
     try{process.kill(-pid,'SIGTERM')}catch{}
     const force=setTimeout(()=>{
      if(child.exitCode===null&&child.signalCode===null)try{process.kill(-pid,'SIGKILL')}catch{}
     },1500)
     force.unref()
    }
   }
   child.stdout.destroy()
   reject(new RunnerFailure(kind,(kind==='timeout'?'실행 시간 초과':'출력 한도 초과')+' · 프로세스 종료와 결과 확인 필요',pid))
  }
  const timer=setTimeout(()=>stop('timeout'),timeout)
  child.stdout.on('data',(chunk:Buffer)=>{
   bytes+=chunk.length
   if(bytes>4194304)stop('overflow')
   else buffers.push(chunk)
  })
  child.once('error',()=>{clearTimeout(timer);reject(new RunnerFailure('spawn','실행기 시작 실패'))})
  child.once('close',code=>{
   clearTimeout(timer)
   if(stopped)return
   try{resolve(decode(code,Buffer.concat(buffers).toString('utf8'),args[0]==='state'?args[1]:args[0]))}
   catch(error){reject(error)}
  })
 })
}
