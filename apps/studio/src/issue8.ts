export function issue8(raw:string){
 if(raw.length>16384)throw Error('크기 초과')
 const {id,title,revision}=JSON.parse(raw)
 if(typeof id!=='string'||!/^[-A-Za-z0-9_]{1,64}$/.test(id)||typeof title!=='string'||!title.trim()||title.length>256||!Number.isSafeInteger(revision)||revision<1)throw Error('이슈 형식 오류')
 return {id,title,revision}
}
// Browser-only sandbox, no persistent storage, network or server authority.
export function mock8(){
 let ticket:{id:string,snapshot:string,until:number}|undefined
 return {
  preview(raw:string,comment:string){
   ticket=undefined
   const snapshot=JSON.stringify({issue:issue8(raw),comment})
   if(!comment.trim()||comment.length>1500)throw Error('댓글 확인')
   ticket={id:crypto.randomUUID(),snapshot,until:Date.now()+60000}
   return {...ticket}
  },
  cancel(){ticket=undefined},
  consume(id:string,raw:string,comment:string){
   const t=ticket
   ticket=undefined
   if(!t||id!==t.id||Date.now()>=t.until||t.snapshot!==JSON.stringify({issue:issue8(raw),comment}))throw Error('재검토 필요')
   return t.snapshot
  }
 }
}
