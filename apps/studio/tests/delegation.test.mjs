import {test} from 'node:test'
import assert from 'node:assert/strict'
import {permits,delegation} from '../src/delegation.ts'
import {compile} from '../src/control.ts'
const d={version:1,slug:'x',hosts:['codex','claude'],steps:['analysis'],starts:10,until:30}
const roles={analyst:'claude',architect:'claude',developer:'codex',tester:'codex',reviewer:'claude',reporter:'codex'}
const nodes=['analysis','approval','design','approval','implement','test','review','report'].map((kind,i)=>({kind,id:String(i),guards:i===1?'analysis':'design',maxCalls:1,retries:0}))
for(let level=0;level<5;level++)for(const host of d.hosts)for(const mode of ['valid','expired','revoked','changed'])
 test(level+' '+host+' '+mode,()=>{
 const draft={roles,nodes,budgetUnits:10,globalMaxCalls:4,autonomy:level,delegation:{...d,hosts:mode==='revoked'?d.hosts.filter(x=>x!==host):d.hosts}}
 const p=compile(draft)
 assert.equal(p.deadline,30)
 assert.equal(p.level>0&&permits(p.delegation,mode==='changed'?'y':'x','analysis',host,mode==='expired'?30:10),level>0&&mode==='valid')
 assert.equal(compile(JSON.parse(JSON.stringify(draft))).hash,p.hash)
})
test('scoped implementation allows at most two corrections and preserves stricter caps',()=>{
 const draft={roles,nodes:nodes.map(n=>({...n,retries:3,maxCalls:8})),budgetUnits:40,globalMaxCalls:30,autonomy:3}
 assert.equal(compile(draft).limits.implement,4)
 assert.equal(compile({...draft,delegation:d}).limits.implement,3)
 assert.equal(compile({...draft,delegation:d,nodes}).limits.implement,1)
})
test('unknown or broadened window rejected',()=>{
 for(const x of [{version:2},{steps:['run']},{extra:true},{until:86400011},{hosts:[]}])assert.throws(()=>delegation({...d,...x}))
 assert.equal(permits(d,'x','test','codex',20),false)
})
