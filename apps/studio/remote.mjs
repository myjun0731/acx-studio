// Explicit, project-specific mutual TLS. The owner stays on loopback.
import {studio} from './src/server.ts'
import {readFileSync,realpathSync} from 'node:fs'
import {isIP} from 'node:net'
import {once} from 'node:events'
import path from 'node:path'
const [project,config,flag]=process.argv.slice(2)
if(!config||flag&&flag!=='--control')throw Error('remote.mjs PROJECT CONFIG.json [--control]')
const root=realpathSync(project)
function outside(file){
 const target=realpathSync(file)
 if(!path.relative(root,target).startsWith('..'+path.sep)&&!path.isAbsolute(path.relative(root,target)))throw Error('Keep TLS configuration outside project')
 return target
}
const {bind,origin,key,cert,ca}=JSON.parse(readFileSync(outside(config),'utf8'))
if(!isIP(bind)||['0.0.0.0','::'].includes(bind))throw Error('Specify a single interface address')
const read=file=>readFileSync(outside(file))
const {server,secure,ticket}=studio(root,false,flag==='--control',undefined,undefined,false,false,{origin,key:read(key),cert:read(cert),ca:read(ca)})
secure.listen(Number(new URL(origin).port||443),bind)
await once(secure,'listening')
server.listen(0,'127.0.0.1')
await once(server,'listening')
console.log('http://127.0.0.1:'+server.address().port+'/#'+ticket)
