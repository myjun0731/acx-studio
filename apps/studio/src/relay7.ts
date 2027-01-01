import {randomUUID} from 'node:crypto'
export type Preview={host:string,task:string,prompt:string}
export function relayGate(timeout=180000){
 let pending:{key:string,nonce:string,payload:Preview,expires:number,finish:(ok:boolean)=>void}|undefined
 return {
  request(key:string,payload:Preview,signal:AbortSignal){
   if(signal.aborted||pending)return Promise.resolve(false)
   return new Promise<boolean>(resolve=>{
    const nonce=randomUUID(),expires=Date.now()+timeout
    const cancel=()=>finish(false)
    const timer=setTimeout(cancel,timeout)
    function finish(ok:boolean){
     if(pending?.nonce!==nonce)return
     clearTimeout(timer)
     signal.removeEventListener('abort',cancel)
     pending=undefined
     resolve(ok&&!signal.aborted&&Date.now()<expires)
    }
    pending={key,nonce,payload,expires,finish}
    signal.addEventListener('abort',cancel,{once:true})
   })
  },
  view(key:string){
   if(pending&&pending.key===key&&Date.now()<pending.expires)return {...pending.payload,expires:pending.expires,nonce:pending.nonce}
   return null
  },
  decide(key:string,nonce:string,ok:boolean){
   if(!pending||key!==pending.key||nonce!==pending.nonce)return false
   pending.finish(ok===true)
   return true
  }
 }
}
