// Compare typed assertions only. Unknown facts never count as evidence.
const scale:Record<string,[string,number]>={원:['KRW',0],만원:['KRW',4],억원:['KRW',8],초:['ms',3],밀리초:['ms',0],ms:['ms',0],건:['count',0],명:['person',0],'%':['percent',0]}
function facts(text:string){
 const rows:{key:string,value:string,line:string}[]=[]
 const re=/^([^:=\n]{1,80})[:=]\s*(-?\d{1,18}(?:\.\d{1,8})?)\s*(원|만원|억원|초|밀리초|ms|건|명|%)\s*\[출처:\s*([^\]@\n]{1,80})@([^\]@\s]{1,40})\]$/
 for(const line of text.normalize('NFKC').split(/\r?\n/)){
  const m=re.exec(line.trim())
  if(!m||!m[1].trim()||!m[4].trim())continue
  const [,label,num,unit,source,rev]=m
  const [kind,power]=scale[unit]
  const decimals=num.split('.')[1]?.length??0
  const value=BigInt(num.replace('.',''))*10n**BigInt(8+power-decimals)
  rows.push({key:JSON.stringify([source.trim(),rev,label.trim(),kind]),value:String(value),line})
 }
 return rows
}
export function quantities(text:string){
 const typed:string[]=[],other:string[]=[]
 const seen=new Map<string,string>()
 let conflict=false
 for(const line of text.normalize('NFKC').split(/\r?\n/)){
  const [row]=facts(line)
  if(row){
   if(seen.has(row.key)&&seen.get(row.key)!==row.value)conflict=true
   seen.set(row.key,row.value)
   typed.push(JSON.stringify([row.key,row.value]))
  }else{
   const values=line.replace(/\[출처:[^\]]*\]/g,'').match(/[+-]?\d+(?:[,.]\d+)*\s*(?:만원|억원|원|밀리초|초|ms|건|개|%|일|월|년|시|분|명|회)/g)??[]
   other.push(...values.map(v=>v.replace(/\s/g,'')))
  }
 }
 return {conflict,typed:typed.sort(),other:other.sort()}
}
function references(source:string){
 const refs=new Map<string,Set<string>>()
 for(const r of facts(source)){
  const values=refs.get(r.key)??new Set<string>()
  values.add(r.value);refs.set(r.key,values)
 }
 return refs
}
export function checkClaims(source:string,answer:string){
 return compare(references(source),answer)
}
function compare(refs:Map<string,Set<string>>,answer:string){
 const parsed=facts(answer)
 const numeric=answer.normalize('NFKC').split(/\r?\n/).filter(s=>/\d/.test(s))
 const unmatched=parsed.filter(r=>refs.get(r.key)?.size!==1||!refs.get(r.key)?.has(r.value)).length
 return {checked:parsed.length-unmatched,held:unmatched+numeric.length-parsed.length}
}
export function digest8(source:string,answers:Record<number,string>,count:number){
 const refs=references(source)
 const rows=Array.from({length:count},(_,i)=>answers[i]??'')
 const unique=new Set<string>(),items:string[]=[]
 let missing=0,held=0,checked=0
 rows.forEach((text,i)=>{
  if(!text.trim()){missing++;return}
  const report=compare(refs,text)
  held+=report.held;checked+=report.checked
  const lines=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
  const lead=lines.find(s=>!unique.has(s))
  const risks=lines.filter(s=>/위험|결정|보류|실패|다음 행동|미확정/.test(s))
  for(const line of [lead,...risks]){
   if(!line||unique.has(line))continue
   unique.add(line)
   items.push('['+(i+1)+'] '+line)
  }
 })
 return {items,missing,held,checked}
}
export function budget8(count:number,calls:number,usd:string){
 if(!Number.isSafeInteger(count)||count<1||!Number.isSafeInteger(calls)||calls<1||!/^\d{1,6}(\.\d{1,6})?$/.test(usd)||Number(usd)<=0)return
 const ceiling=BigInt(usd.split('.')[0])*1000000n+BigInt((usd.split('.')[1]??'').padEnd(6,'0'))
 const total=ceiling*BigInt(count)*BigInt(calls)
 return {calls:count*calls,usd:String(total/1000000n)+'.'+String(total%1000000n).padStart(6,'0')}
}
