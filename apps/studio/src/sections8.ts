export function assemble8(parts:string[],answers:Record<number,string>){
 if(!parts.length||parts.some((_,i)=>!answers[i]?.trim()))return ''
 return parts.map((_,i)=>answers[i].trim()).join('\n\n')
}
export function checkpoint8(raw:string,slug:string){
 if(raw.length>4000000)throw Error('파일 크기 확인')
 const value=JSON.parse(raw)
 if(value?.schema!=='studio.sections/8'||!slug||value.slug!==slug||typeof value.text!=='string'||!value.text.trim()||!Array.isArray(value.answers))throw Error('대상 확인')
 const parts=sections(value.text)
 if(value.answers.length!==parts.length)throw Error('부분 수 확인')
 const answers:Record<number,string>={}
 value.answers.forEach((item:unknown,i:number)=>{
  if(typeof item!=='string'||item.length>8000)throw Error('내용 확인')
  if(item.trim())answers[i]=item
 })
 return {text:value.text as string,answers}
}
// Slice by Unicode scalar values, counting escaped JSON payload and envelope.
export function sections(text:string,limit=3800){
 if(!Number.isInteger(limit)||limit<8||limit>4000||text.length>120000)throw Error('문서 범위 확인')
 const parts:string[]=[]
 let part='',size=2
 for(const c of text){
  const cost=JSON.stringify(c).length-2
  if(size+cost>limit){parts.push(part);part='';size=2}
  part+=c
  size+=cost
 }
 if(part)parts.push(part)
 return parts
}
