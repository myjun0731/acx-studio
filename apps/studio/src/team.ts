import {randomBytes,randomUUID} from 'node:crypto'
import type {ServerResponse} from 'node:http'

type Role='owner'|'operator'|'reviewer'|'viewer'
type Member={id:string,name:string,role:Role,streams:Set<ServerResponse>}
const secret=()=>randomBytes(32).toString('hex')
const operations=['pause','resume','checkpoint','verify','recovery','step','continue','bind']
export function localTeam(){
 const members=new Map<string,Member>()
 const tickets=new Map<string,Member>()
 const sessions=new Map<string,Member>()
 const cookie='studio_'+randomBytes(12).toString('hex')+'='
 const events:{at:string,name:string,action:string,status:string}[]=[]
 function add(name:string,role:Role){
  const member:Member={id:randomUUID(),name,role,streams:new Set()}
  const ticket=secret()
  tickets.set(ticket,member)
  members.set(member.id,member)
  return ticket
 }
 const ticket=add('Owner','owner')
 function invite(name:unknown,role:unknown){
  if(typeof name!=='string'||!/^[-\p{L}\p{N}_ .]{1,32}$/u.test(name)||!name.trim()||
     members.size>=33||[...members.values()].some(m=>m.name.toLowerCase()===name.trim().toLowerCase()))return
  if(role==='viewer'||role==='operator'||role==='reviewer')return add(name.trim(),role)
 }
 function login(key:string){
  const member=tickets.get(key)
  if(!member)return
  tickets.delete(key)
  const value=cookie+secret()
  sessions.set(value,member)
  return value
 }
 function authenticate(header=''){
  return sessions.get(header.split(/;\s*/).find(s=>s.startsWith(cookie))??'')
 }
 function revoke(id:string){
  const member=members.get(id)
  if(!member||member.role==='owner')return false
  members.delete(id)
  for(const map of [tickets,sessions])for(const [key,m] of map)if(m===member)map.delete(key)
  for(const stream of member.streams)stream.destroy()
  return true
 }
 function allowed(member:Member,action:string){
  if(!members.has(member.id))return false
  switch(member.role){
   case 'owner':return true
   case 'operator':return operations.includes(action)||action==='create'
   case 'reviewer':return action==='approve'||action==='verify'
   default:return false
  }
 }
 function audit(member:Member,action:string,status:string){
  events.unshift({at:new Date().toISOString(),name:member.name,action,status})
  if(events.length>100)events.pop()
 }
 function view({name,role}:Member){
  return {name,role,members:role==='owner'?[...members.values()].filter(m=>m.role!=='owner').map(({id,name,role})=>({id,name,role})):[],events}
 }
 return {ticket,invite,login,authenticate,revoke,allowed,audit,view}
}
