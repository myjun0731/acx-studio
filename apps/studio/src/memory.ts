export const labels=['실패 진단','진행 확인','성능 검토','변경 검토']
export type Example={text:string,label:string}
export type Card={decision:string;source:string;until:string;revision:string;examples?:Example[]}
const bytes=(s:string)=>new TextEncoder().encode(s)
async function derive(pass:string,salt:Uint8Array<ArrayBuffer>){
 if(pass.trim().length<16)throw Error('passphrase')
 const key=await crypto.subtle.importKey('raw',bytes(pass),'PBKDF2',false,['deriveKey'])
 return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',iterations:600000,salt},key,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])
}
export async function seal(card:Card,pass:string,task:string){
 const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12))
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:bytes('acx1:'+task)},await derive(pass,salt),bytes(JSON.stringify(card)))
 return new Blob([salt,iv,cipher])
}
export async function openCard(file:Blob,pass:string,task:string,revision:string):Promise<Card>{
 if(file.size>65536||file.size<44)throw Error('size')
 const b=new Uint8Array(await file.arrayBuffer())
 const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:b.slice(16,28),additionalData:bytes('acx1:'+task)},await derive(pass,b.slice(0,16)),b.slice(28))
 const {decision,source,until,revision:r,examples=[]}=JSON.parse(new TextDecoder().decode(raw))
 const valid=(v:unknown,max:number)=>typeof v==='string'&&!!v.trim()&&v.length<=max
 if(!revision||r!==revision||!valid(decision,500)||!valid(source,220)||typeof until!=='string'||
   !(Date.parse(until)>Date.now()&&Date.parse(until)<=Date.now()+90*86400000)||
   !Array.isArray(examples)||examples.length>30||examples.some(e=>!valid(e.text,120)||!labels.includes(e.label)))throw Error('invalid')
 return {decision,source,until,revision,examples:examples.map(({text,label}:Example)=>({text,label}))}
}
// Refit class centroids on confirmed character bigrams. No persisted derived weights.
export function train(examples:Example[]){
 const features=(s:string)=>{
  const t=s.normalize('NFKC').toLowerCase().replace(/\s/g,'')
  return new Set(Array.from({length:t.length-1},(_,i)=>t.slice(i,i+2)))
 }
 const classes=labels.map(label=>{
  const counts=new Map<string,number>()
  for(const e of examples)if(e.label===label)for(const x of features(e.text))counts.set(x,(counts.get(x)||0)+1)
  return {label,counts,norm:Math.hypot(...counts.values())}
 })
 return (text:string)=>{
  const xs=features(text)
  const scores=classes.map(({label,counts,norm})=>({label,score:[...xs].reduce((v,x)=>v+(counts.get(x)||0),0)/(norm*Math.sqrt(xs.size)||1)})).sort((a,b)=>b.score-a.score)
  return scores[0].score>=.45&&scores[0].score-scores[1].score>.1?scores[0].label:''
 }
}
