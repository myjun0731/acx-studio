import {randomBytes,randomUUID} from 'node:crypto'
import type {ServerResponse} from 'node:http'

type Role='owner'|'operator'|'reviewer'|'viewer'
type Guest=Exclude<Role,'owner'>
type Member={id:string,name:string,role:Role,projects:Map<string,Guest>,streams:Set<ServerResponse>}
type Ticket={member:Member,expiresAt:number}
// fingerprint is set only for sessions created by a remote TLS client; local sessions never carry one.
type Session={member:Member,fingerprint?:string,expiresAt:number,timer?:ReturnType<typeof setTimeout>}
export type TeamOptions={
 onAudit?:(id:string,action:string,status:string)=>void
 inviteTtlMs?:number      // unused invite links (default 24h); the local owner ticket never expires
 sessionTtlMs?:number     // invited member sessions (default 8h)
 ownerSessionTtlMs?:number// local owner session (default Infinity: backward compatible)
 now?:()=>number
}

const HOUR=3_600_000
const MAX_DELAY=2**31-1
const MAX_PROJECTS=64
const secret=()=>randomBytes(32).toString('hex')
const operations=['pause','resume','checkpoint','verify','recovery','step','continue','bind']
const projectPattern=/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const isGuest=(role:unknown):role is Guest=>role==='viewer'||role==='operator'||role==='reviewer'
function duration(value:unknown,fallback:number,name:string):number{
 if(value===undefined)return fallback
 if(typeof value==='number'&&(value===Infinity||Number.isFinite(value)&&value>0))return value
 throw RangeError(name+' must be a positive number of milliseconds or Infinity')
}
// Accepts SHA-256 certificate fingerprints as 64 hex digits or colon-separated pairs (tls fingerprint256).
function fingerprintOf(value:unknown){
 if(typeof value!=='string'||!/^(?:[0-9A-Fa-f]{64}|(?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2})$/.test(value))return
 return value.replaceAll(':','').toUpperCase()
}
function projectsOf(value:unknown){
 const projects=new Map<string,Guest>()
 if(value===undefined)return projects
 if(!value||typeof value!=='object'||Array.isArray(value))return
 const entries=Object.entries(value)
 if(entries.length>MAX_PROJECTS)return
 for(const [project,role] of entries){
  if(!projectPattern.test(project)||!isGuest(role))return
  projects.set(project,role)
 }
 return projects
}

export function localTeam(options:TeamOptions={}){
 const now=options.now??Date.now
 const inviteTtl=duration(options.inviteTtlMs,24*HOUR,'inviteTtlMs')
 const sessionTtl=duration(options.sessionTtlMs,8*HOUR,'sessionTtlMs')
 const ownerSessionTtl=duration(options.ownerSessionTtlMs,Infinity,'ownerSessionTtlMs')
 const members=new Map<string,Member>()
 const tickets=new Map<string,Ticket>()
 const sessions=new Map<string,Session>()
 const cookie='studio_'+randomBytes(12).toString('hex')+'='
 const events:{at:string,name:string,action:string,status:string}[]=[]
 function add(name:string,role:Role,projects=new Map<string,Guest>()){
  const member:Member={id:randomUUID(),name,role,projects,streams:new Set()}
  const ticket=secret()
  tickets.set(ticket,{member,expiresAt:role==='owner'?Infinity:now()+inviteTtl})
  members.set(member.id,member)
  return ticket
 }
 const ticket=add('Owner','owner')
 function disconnect(member:Member){
  for(const stream of member.streams)stream.destroy()
  member.streams.clear()
 }
 function remove(member:Member){
  members.delete(member.id)
  for(const [key,t] of tickets)if(t.member===member)tickets.delete(key)
  for(const [key,s] of sessions)if(s.member===member){clearTimeout(s.timer);sessions.delete(key)}
  disconnect(member)
 }
 function expire(value:string,session:Session){
  if(sessions.get(value)!==session)return
  clearTimeout(session.timer)
  sessions.delete(value)
  audit(session.member,'session','expired')
  // Owner cannot be removed; its expired session only loses its live streams.
  if(session.member.role==='owner')disconnect(session.member)
  else remove(session.member)
 }
 function schedule(value:string,session:Session){
  if(!Number.isFinite(session.expiresAt))return
  clearTimeout(session.timer)
  session.timer=setTimeout(()=>{
   if(sessions.get(value)!==session)return
   if(now()>=session.expiresAt)expire(value,session)
   else schedule(value,session)
  },Math.min(MAX_DELAY,Math.max(1,session.expiresAt-now())))
  session.timer.unref?.()
 }
 function sweep(){
  const at=now()
  for(const [key,t] of tickets)if(at>=t.expiresAt){
   tickets.delete(key)
   if(t.member.role!=='owner'&&![...sessions.values()].some(s=>s.member===t.member)){
    audit(t.member,'invite','expired')
    remove(t.member)
   }
  }
  for(const [value,session] of sessions)if(at>=session.expiresAt)expire(value,session)
 }
 function invite(name:unknown,role:unknown,settings?:{projects?:unknown}){
  sweep()
  if(typeof name!=='string'||!/^[-\p{L}\p{N}_ .]{1,32}$/u.test(name)||!name.trim()||
     members.size>=33||[...members.values()].some(m=>m.name.toLowerCase()===name.trim().toLowerCase()))return
  const projects=projectsOf(settings?.projects)
  if(isGuest(role)&&projects)return add(name.trim(),role,projects)
 }
 // fingerprint omitted: local login. fingerprint given: remote TLS client certificate (SHA-256); owners are local only.
 function login(key:string,fingerprint?:string){
  sweep()
  const t=tickets.get(key)
  if(!t)return
  const remote=fingerprint===undefined?undefined:fingerprintOf(fingerprint)
  if(fingerprint!==undefined&&(!remote||t.member.role==='owner')){
   audit(t.member,'remote-login','denied')
   return
  }
  tickets.delete(key)
  const value=cookie+secret()
  const session:Session={member:t.member,fingerprint:remote,expiresAt:now()+(t.member.role==='owner'?ownerSessionTtl:sessionTtl)}
  sessions.set(value,session)
  schedule(value,session)
  return value
 }
 // Sessions authenticate only on the transport that created them and, if remote, with the same certificate.
 function authenticate(header:string|undefined='',fingerprint?:string){
  const value=header.split(/;\s*/).find(s=>s.startsWith(cookie))
  const session=value?sessions.get(value):undefined
  if(!value||!session)return
  if(now()>=session.expiresAt){expire(value,session);return}
  const match=fingerprint===undefined?session.fingerprint===undefined:
   session.fingerprint!==undefined&&fingerprintOf(fingerprint)===session.fingerprint
  if(!match||fingerprint!==undefined&&session.member.role==='owner'){
   audit(session.member,'session-binding','denied')
   return
  }
  return session.member
 }
 function revoke(id:string){
  const member=members.get(id)
  if(!member||member.role==='owner')return false
  remove(member)
  return true
 }
 function roleIn(member:Member,project?:string):Role{
  if(member.role==='owner'||typeof project!=='string')return member.role
  return member.projects.get(project)??member.role
 }
 // role null/undefined removes the project override and falls back to the member's base role.
 function grant(id:string,project:unknown,role:unknown){
  const member=members.get(id)
  if(!member||member.role==='owner'||typeof project!=='string'||!projectPattern.test(project))return false
  if(role===null||role===undefined)return member.projects.delete(project)
  if(!isGuest(role)||!member.projects.has(project)&&member.projects.size>=MAX_PROJECTS)return false
  member.projects.set(project,role)
  return true
 }
 function allowed(member:Member,action:string,project?:string){
  if(members.get(member.id)!==member)return false
  switch(roleIn(member,project)){
   case 'owner':return true
   case 'operator':return operations.includes(action)||action==='create'
   case 'reviewer':return action==='approve'||action==='verify'
   default:return false
  }
 }
 function audit(member:Member,action:string,status:string){
  try{options.onAudit?.(member.id,action,status)}catch{console.warn('Audit write failed')}
  events.unshift({at:new Date(now()).toISOString(),name:member.name,action,status})
  if(events.length>100)events.pop()
 }
 function describe(member:Member){
  const session=[...sessions.values()].find(s=>s.member===member)
  const pending=session?undefined:[...tickets.values()].find(t=>t.member===member)
  const expiresAt=(session??pending)?.expiresAt
  return {id:member.id,name:member.name,role:member.role,projects:Object.fromEntries(member.projects),
   pending:!session,remote:!!session?.fingerprint,expiresAt:expiresAt!==undefined&&Number.isFinite(expiresAt)?new Date(expiresAt).toISOString():null}
 }
 function view(member:Member){
  sweep()
  const {name,role}=member
  return {name,role,projects:Object.fromEntries(member.projects),
   members:role==='owner'?[...members.values()].filter(m=>m.role!=='owner').map(describe):[],events}
 }
 function dispose(){
  for(const session of sessions.values())clearTimeout(session.timer)
 }
 return {ticket,invite,login,authenticate,revoke,allowed,roleIn,grant,audit,view,sweep,dispose}
}
