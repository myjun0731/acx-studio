import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
import {localTeam} from '../src/team.ts'

const HOUR=3_600_000
const FP='AB:'.repeat(31)+'AB'
const OTHER='CD'.repeat(32)
function clock(start=Date.parse('2026-12-20T00:00:00Z')){
 const c={t:start,now:()=>c.t,advance:ms=>{c.t+=ms}}
 return c
}
const stream=()=>{const s={closed:false,destroy(){s.closed=true}};return s}
const owner=team=>team.authenticate(team.login(team.ticket))

test('defaults keep the local owner ticket and session alive',t=>{
 const c=clock()
 const team=localTeam({now:c.now})
 t.after(team.dispose)
 c.advance(365*24*HOUR)
 const cookie=team.login(team.ticket)
 assert.ok(cookie)
 c.advance(365*24*HOUR)
 team.sweep()
 const member=team.authenticate(cookie)
 assert.equal(member?.role,'owner')
 assert.ok(team.allowed(member,'reconcile'))
})

test('invites expire, free their slot and are audited',t=>{
 const c=clock()
 const team=localTeam({now:c.now,inviteTtlMs:HOUR})
 t.after(team.dispose)
 const boss=owner(team)
 const key=team.invite('late','viewer')
 assert.equal(team.view(boss).members[0].pending,true)
 c.advance(HOUR)
 assert.equal(team.login(key),undefined)
 const view=team.view(boss)
 assert.deepEqual(view.members,[])
 assert.ok(view.events.some(e=>e.name==='late'&&e.action==='invite'&&e.status==='expired'))
 assert.ok(team.invite('late','viewer'),'name is reusable after expiry')
})

test('invites used before expiry are not removed by the invite deadline',t=>{
 const c=clock()
 const team=localTeam({now:c.now,inviteTtlMs:HOUR,sessionTtlMs:4*HOUR})
 t.after(team.dispose)
 const cookie=team.login(team.invite('early','operator'))
 c.advance(2*HOUR)
 assert.equal(team.authenticate(cookie)?.name,'early')
})

test('expired sessions are rejected, removed and their live streams closed',t=>{
 const c=clock()
 const team=localTeam({now:c.now,sessionTtlMs:HOUR})
 t.after(team.dispose)
 const boss=owner(team)
 const cookie=team.login(team.invite('op','operator'))
 const member=team.authenticate(cookie)
 const live=stream()
 member.streams.add(live)
 assert.match(team.view(boss).members[0].expiresAt,/^2026-12-20T01:00:00/)
 c.advance(HOUR-1)
 assert.equal(team.authenticate(cookie),member)
 c.advance(1)
 assert.equal(team.authenticate(cookie),undefined)
 assert.ok(live.closed)
 assert.equal(team.allowed(member,'pause'),false)
 const view=team.view(boss)
 assert.deepEqual(view.members,[])
 assert.ok(view.events.some(e=>e.name==='op'&&e.action==='session'&&e.status==='expired'))
})

test('session timers disconnect idle streams without any request',async t=>{
 const team=localTeam({sessionTtlMs:30})
 t.after(team.dispose)
 const member=team.authenticate(team.login(team.invite('idle','viewer')))
 const live=stream()
 member.streams.add(live)
 for(let n=0;n<50&&!live.closed;n++)await sleep(20)
 assert.ok(live.closed)
 assert.equal(team.allowed(member,'verify'),false)
})

test('opt-in owner expiry drops owner streams but keeps the owner member',t=>{
 const c=clock()
 const team=localTeam({now:c.now,ownerSessionTtlMs:HOUR})
 t.after(team.dispose)
 const cookie=team.login(team.ticket)
 const boss=team.authenticate(cookie)
 const live=stream()
 boss.streams.add(live)
 c.advance(HOUR)
 team.sweep()
 assert.ok(live.closed)
 assert.equal(team.authenticate(cookie),undefined)
 assert.equal(team.revoke(boss.id),false)
})

test('remote logins bind to the certificate fingerprint and deny owners',t=>{
 const team=localTeam()
 t.after(team.dispose)
 assert.equal(team.login(team.ticket,FP),undefined)
 const local=team.login(team.ticket)
 assert.ok(local,'remote owner attempt does not consume the local owner ticket')
 assert.equal(team.authenticate(local,FP),undefined,'local session over remote transport')
 const boss=team.authenticate(local)
 assert.equal(boss.role,'owner')

 const key=team.invite('remote','reviewer')
 assert.equal(team.login(key,'not-a-fingerprint'),undefined)
 assert.equal(team.login(key,''),undefined)
 const remote=team.login(key,FP)
 assert.ok(remote,'bad fingerprints do not consume the invite')
 assert.equal(team.login(key,FP),undefined,'invite is one-time')
 const member=team.authenticate(remote,FP.replaceAll(':','').toLowerCase())
 assert.equal(member?.name,'remote')
 assert.equal(team.authenticate(remote,OTHER),undefined,'wrong certificate')
 assert.equal(team.authenticate(remote),undefined,'remote session over local transport')
 assert.equal(team.authenticate(remote,'garbage'),undefined)
 assert.equal(team.authenticate(remote,FP),member,'rejections do not end the bound session')
 const view=team.view(boss)
 assert.equal(view.members[0].remote,true)
 assert.ok(view.events.some(e=>e.name==='Owner'&&e.action==='remote-login'&&e.status==='denied'))
 assert.ok(view.events.some(e=>e.name==='remote'&&e.action==='session-binding'&&e.status==='denied'))

 const localGuest=team.login(team.invite('desk','viewer'))
 assert.equal(team.authenticate(localGuest,FP),undefined)
 assert.equal(team.authenticate(localGuest)?.name,'desk')
})

test('project roles override the base role only inside that project',t=>{
 const team=localTeam()
 t.after(team.dispose)
 const boss=owner(team)
 assert.equal(team.invite('bad','viewer',{projects:{'../x':'operator'}}),undefined)
 assert.equal(team.invite('bad','viewer',{projects:{demo:'owner'}}),undefined)
 assert.equal(team.invite('bad','viewer',{projects:['demo']}),undefined)
 const many=Object.fromEntries(Array.from({length:65},(_,n)=>['p'+n,'viewer']))
 assert.equal(team.invite('bad','viewer',{projects:many}),undefined)

 const member=team.authenticate(team.login(team.invite('ana','viewer',{projects:{demo:'operator',docs:'reviewer'}})))
 assert.equal(team.roleIn(member),'viewer')
 assert.equal(team.roleIn(member,'demo'),'operator')
 assert.ok(team.allowed(member,'pause','demo'))
 assert.equal(team.allowed(member,'pause'),false)
 assert.equal(team.allowed(member,'pause','other'),false)
 assert.ok(team.allowed(member,'approve','docs'))
 assert.equal(team.allowed(member,'approve','demo'),false)
 assert.deepEqual(team.view(member).projects,{demo:'operator',docs:'reviewer'})
 assert.deepEqual(team.view(member).members,[])

 assert.ok(team.grant(member.id,'demo','viewer'))
 assert.equal(team.allowed(member,'pause','demo'),false)
 assert.ok(team.grant(member.id,'docs',null))
 assert.equal(team.roleIn(member,'docs'),'viewer')
 assert.equal(team.grant(member.id,'demo','owner'),false)
 assert.equal(team.grant(member.id,'../demo','operator'),false)
 assert.equal(team.grant(boss.id,'demo','viewer'),false)
 assert.equal(team.grant('missing','demo','viewer'),false)
 assert.equal(team.roleIn(boss,'demo'),'owner')
 assert.ok(team.allowed(boss,'reconcile','demo'))
 assert.deepEqual(team.view(boss).members.find(m=>m.name==='ana').projects,{demo:'viewer'})

 assert.ok(team.revoke(member.id))
 assert.equal(team.allowed(member,'pause','demo'),false)
})

test('invalid lifetimes are rejected',()=>{
 for(const value of [0,-1,NaN,'1'])assert.throws(()=>localTeam({sessionTtlMs:value}),RangeError)
 assert.throws(()=>localTeam({inviteTtlMs:-5}),RangeError)
 localTeam({ownerSessionTtlMs:Infinity}).dispose()
})
