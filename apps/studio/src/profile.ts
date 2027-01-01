export const classes=['미분류','공개','개인','사내','고객','기밀'] as const
export function profile(args:string[]){
 const p=args.find(a=>a.startsWith('--profile='))?.slice(10)
 if(p===undefined)return
 if(!['view','assistant','analysis','development','delegated'].includes(p))throw Error('지원하지 않는 프로필')
 if(args.some(a=>/^--(control|editor|dev-tools|task|request)(=|$)/.test(a)))throw Error('프로필과 개별 권한을 함께 지정할 수 없습니다.')
 return {name:p,assistant:p!=='view',analysis:p==='analysis',control:['development','delegated'].includes(p),editor:p==='development'}
}
export function eligible(label:unknown,tasks:{host:string,prompt:string,role:string}[],allowed:string){
 const hosts=allowed.split(',').map(x=>x.trim())
 return label==='공개'&&tasks.length>0&&tasks.every(t=>hosts.includes(t.host)&&!/(?:Bearer\s+\S+|gh[pousr]_[a-z0-9]{12,}|sk-[a-z0-9_-]{16,}|BEGIN [A-Z ]*PRIVATE KEY|비밀번호|기밀|외부\s*(?:전송\s*)?금지|password\s*[:=]|api[_-]?key\s*[:=])/i.test((t.role+' '+t.prompt).normalize('NFKC').replace(/[\u200b-\u200f\u2060\u00ad\ufeff]/g,'')))
}
