// Synthetic roundtrip. Operators must attest physical separation independently.
import {encode,decode} from '../src/lesson7.ts'
import {randomBytes,createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
const [action,folder]=process.argv.slice(2)
if(!folder||!['start','reply','verify'].includes(action))throw Error('start|reply|verify <dedicated exchange directory>')
const token=process.env.ACX_SYNTHETIC_PAIR
if(!token||token.length<20)throw Error('Use a unique synthetic test passphrase in ACX_SYNTHETIC_PAIR (20+ chars)')
const here=fs.realpathSync(folder)
if(path.relative(path.resolve(folder),here)||!/^acx-pair-[a-z0-9-]{6,50}$/i.test(path.basename(here))||fs.readdirSync(here).some(f=>!['A.json','B.json','A.acx','B.acx'].includes(f)))throw Error('Use an isolated acx-pair-<id> directory')
const write=(name,value)=>fs.writeFileSync(path.join(here,name),value,{flag:'wx',mode:0o600})
const read=name=>{
 const file=path.join(here,name),s=fs.lstatSync(file)
 if(!s.isFile()||s.nlink!==1||s.size>65536)throw Error('Unexpected input')
 return fs.readFileSync(file)
}
const pin=(input)=>createHash('sha256').update(input).digest('hex')
const scope='test-only'
const nonce=()=>randomBytes(16).toString('hex')
if(action==='start'){
 const id=randomBytes(16).toString('hex')
 const row={device:'A',seq:1,previous:'',value:1,at:Date.now()}
 const body=Buffer.from(await (await encode(row,token,scope+id)).arrayBuffer())
 write('A.acx',body)
 write('A.json',JSON.stringify({id,origin:nonce(),digest:pin(body)}))
 console.log('A prepared')
}else{
 const {id,origin,digest}=JSON.parse(read('A.json'))
 const a=read('A.acx')
 assert.equal(pin(a),digest)
 const row=await decode(new Blob([a]),token,scope+id)
 assert.equal(row.value,1)
 await assert.rejects(decode(new Blob([a]),token+'!',scope+id))
 if(action==='reply'){
  const reply=nonce()
  const b=await encode({...row,device:'B',value:null,seq:2,previous:'A-1',at:Date.now()},token,scope+id+digest+reply)
  const response=Buffer.from(await b.arrayBuffer())
  write('B.acx',response)
  write('B.json',JSON.stringify({reply,hash:pin(response)}))
  console.log('B decoded and replied')
 }else{
  const {reply,hash}=JSON.parse(read('B.json'))
  assert.equal(hash,pin(read('B.acx')))
  const b=await decode(new Blob([read('B.acx')]),token,scope+id+digest+reply)
  assert.equal(b.value,null)
  assert.equal(b.previous,'A-1')
  console.log('PASS synthetic exchange; confirm hardware and actual vault recovery separately')
 }
}
