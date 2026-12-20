import test from 'node:test'
import assert from 'node:assert/strict'
import {receipt,jsReceipt} from '../src/probes.ts'
test('probe accepts only expected public tool invocation and matched result',()=>{
 const call={type:'tool_use',name:'mcp__learn__microsoft_docs_search',id:'1',input:{query:'TypeScript'}}
 const answer={type:'tool_result',tool_use_id:'1',content:JSON.stringify({results:[{title:'TypeScript docs'}]})}
 function stream(c,a){return [{type:'assistant',message:{content:[c]}},{type:'user',message:{content:[a]}},{type:'result',subtype:'success'}].map(r=>JSON.stringify(r)).join('\n')}
 assert.equal(receipt(stream(call,answer)),true)
 for(const change of [{tool_use_id:'2'},{is_error:true},{content:'OK'}])assert.equal(receipt(stream(call,{...answer,...change})),false)
 assert.equal(receipt(stream({...call,name:'bad'},answer)),false)
 assert.equal(receipt('OK'),false)
})
test('reject malformed or failed arithmetic response',()=>{
 const r={id:3,jsonrpc:'2.0',result:{content:[{type:'text',text:'42'}]}}
 assert.equal(jsReceipt(r),true)
 assert.equal(jsReceipt({...r,id:1}),false)
 assert.equal(jsReceipt({...r,error:true}),false)
})
