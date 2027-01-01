export interface WindowPolicy {
 version:1; slug:string; starts:number; until:number; hosts:string[]; steps:string[]
}
export function delegation(raw:unknown):WindowPolicy|undefined{
 if(raw===undefined)return
 const d=raw as WindowPolicy
 const list=(v:string[],allowed:string[])=>Array.isArray(v)&&v.length>0&&v.length<=allowed.length&&
  new Set(v).size===v.length&&v.every(x=>allowed.includes(x))
 if(!d||d.version!==1||Object.keys(d).some(k=>!['version','slug','starts','until','hosts','steps'].includes(k))||
  typeof d.slug!=='string'||!d.slug||!Number.isSafeInteger(d.starts)||!Number.isSafeInteger(d.until)||
  d.starts>=d.until||d.until-d.starts>86400000||!list(d.hosts,['claude','codex'])||
  !list(d.steps,['analysis','design','implement','test','review','report']))throw Error('위임 범위 또는 기한 오류')
 return d
}
export function permits(window:unknown,slug:string,stage:string,host:string,now=Date.now()){
 const d=delegation(window)
 return !d||d.slug===slug&&d.starts<=now&&now<d.until&&d.hosts.includes(host)&&d.steps.includes(stage)
}
