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
