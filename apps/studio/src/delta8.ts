type Row={slug:string}
type View={runs:Row[],seq:number,epoch:string,freshness:string}
export function diff8(base:View|undefined,next:View){
 if(!base||!base.epoch||base.epoch!==next.epoch||base.seq>=next.seq||Math.floor(base.seq/15)!==Math.floor(next.seq/15)||base.freshness!=='live'||next.freshness!=='live')return
 const {runs,...meta}=next
 const old=new Map(base.runs.map(r=>[r.slug,r]))
 const order=runs.map(r=>r.slug)
 if(old.size!==base.runs.length||new Set(order).size!==runs.length)return
 const updates=runs.filter(r=>JSON.stringify(r)!==JSON.stringify(old.get(r.slug)))
 if(updates.length>runs.length/2)return
 const same=base.runs.length===order.length&&order.every((id,i)=>base.runs[i].slug===id)
 return {base:base.seq,meta,updates,order:same?null:order}
}
export function apply8(base:View|undefined,patch:NonNullable<ReturnType<typeof diff8>>){
 if(!base||base.epoch!==patch.meta.epoch||base.seq!==patch.base||patch.meta.seq<=base.seq)throw Error('snapshot required')
 const rows=new Map(base.runs.map(r=>[r.slug,r]))
 for(const r of patch.updates)rows.set(r.slug,r)
 const order=patch.order??base.runs.map(r=>r.slug)
 if(new Set(order).size!==order.length||order.some(id=>!rows.has(id)))throw Error('invalid order')
 return {...patch.meta,runs:order.map(id=>rows.get(id)!)}
}
