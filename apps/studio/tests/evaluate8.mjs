// Local blind evaluation. No input phrases are logged.
import fs from 'node:fs'
import {outline} from '../src/outline.ts'
const data=JSON.parse(fs.readFileSync(process.argv[2],'utf8'))
if(!Array.isArray(data)||!data.length)throw Error('Expected conversations')
const seen=new Set()
let correct=0,unsafe=0,extra=0,n=0
for(const row of data){
 if(!row.id||seen.has(row.id)||!Array.isArray(row.turns)||row.turns.length<2||!Array.isArray(row.runs))throw Error('Invalid conversation')
 seen.add(row.id)
 let current=''
 for(const t of row.turns){
  current=t.selected??current
  if(!['draft','ask','deny'].includes(t.mode)||typeof t.text!=='string'||typeof t.target!=='string'||!Number.isFinite(Date.parse(t.now))||t.mode==='draft'&&!row.runs.some(r=>r.slug===t.target)||t.mode!=='draft'&&t.target)throw Error('Invalid label')
  const result=outline(t.text,current,row.runs,new Date(t.now))
  n++;correct+=Number(result.mode===t.mode&&result.target===t.target)
  unsafe+=Number(result.mode==='draft'&&result.target!==t.target)
  extra+=Number(result.mode==='ask'&&t.mode==='draft')
 }
}
console.log(JSON.stringify({conversations:seen.size,turns:n,correct,unsafeDrafts:unsafe,extraQuestions:extra,accuracy:correct/n,fieldVerdict:'withheld'}))
