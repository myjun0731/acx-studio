'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {route}=require('./route.cjs');
function validate(policy={},tasks=[],initial){
  if(initial!==undefined){
    assert(policy&&typeof policy==='object'&&!Array.isArray(policy),'invalid policy');
    validate(initial);
    for(const k of ['totalUSD','perCallUSD','maxCalls']){
      if(initial[k]!==undefined)assert(policy?.[k]<=initial[k],'cannot remove or increase initial '+k);
    }
    if(initial.localOnly)policy={...policy,localOnly:true};
  }
  assert(policy&&typeof policy==='object'&&!Array.isArray(policy));
  for(const k of Object.keys(policy))assert(['totalUSD','perCallUSD','maxCalls','retry','retryByReason','freshAtUSD','models','context','localOnly'].includes(k),'unknown policy field '+k);
  if('totalUSD' in policy||'perCallUSD' in policy){
    for(const v of [policy.totalUSD,policy.perCallUSD])
      assert(Number.isFinite(v)&&v>=0.01&&v<=1e6&&Number(v.toFixed(6))===v,'expected positive USD limits with up to six decimals');
    assert(policy.perCallUSD<=policy.totalUSD,'call limit exceeds total');
  }
  assert(['full','compact'].includes(policy.context??'full'),'unknown context mode');
  if('maxCalls' in policy)assert(Number.isSafeInteger(policy.maxCalls)&&policy.maxCalls>0,'invalid request call limit');
  route(policy);
  if('localOnly' in policy)assert.equal(typeof policy.localOnly,'boolean');
  for(const t of tasks){
    route(policy,t);
    if(t.execution!==undefined){
      const e=t.execution;
      assert(e&&typeof e==='object'&&!Array.isArray(e)&&Object.keys(e).every(k=>['maxCalls','localOnly','maxUSD','maxTokens'].includes(k)),'invalid task policy');
      if('localOnly' in e)assert.equal(typeof e.localOnly,'boolean');
      if('maxUSD' in e)assert(policy.perCallUSD&&Number.isFinite(e.maxUSD)&&e.maxUSD>=policy.perCallUSD&&e.maxUSD<=policy.totalUSD&&Number(e.maxUSD.toFixed(6))===e.maxUSD,'invalid task USD budget');
      if('maxTokens' in e)assert(Number.isSafeInteger(e.maxTokens)&&e.maxTokens>0,'invalid task token budget');
      if('maxCalls' in e)assert(Number.isInteger(e.maxCalls)&&e.maxCalls>=1&&e.maxCalls<=3,'maxCalls 1..3');
    }
    if(t.skillPlan!==undefined)assert(Array.isArray(t.skillPlan)&&t.skillPlan.length<=8&&t.skillPlan.every(s=>
      s&&['GPT','Claude Code'].includes(s.role)&&typeof s.skill==='string'&&/^[a-z0-9-]+$/.test(s.skill)&&
      typeof s.description==='string'&&s.description.length<=500),'invalid skill plan');
  }
  return policy;
}
function ledger(file){
  const calls=new Map();
  if(fs.existsSync(file))for(const line of fs.readFileSync(file,'utf8').split('\n')){
    if(!line.trim())continue;
    const row=JSON.parse(line);
    calls.set(row.callId||calls.size,row);
  }
  return [...calls.values()];
}
function balance(rows,policy){
  if(!policy.totalUSD)return null;
  let left=Math.round(policy.totalUSD*1e6);
  for(const r of rows){
    const n=r.usd??r.limit;
    if(!Number.isFinite(n)||n<0)return 0;
    left-=Math.ceil(n*1e6-1e-8);
  }
  return Math.max(0,left)/1e6;
}
function taskUsage(rows,policy,task){
  const used=rows.filter(r=>r.taskId===task.id),e=task.execution||{};
  const remainingUSD=e.maxUSD?balance(used,{totalUSD:e.maxUSD}):null;
  let tokens=0,unknown=0;
  for(const {metrics:m} of used){
    if([m?.input,m?.output].every(n=>Number.isSafeInteger(n)&&n>=0))tokens+=m.input+m.output;
    else unknown++;
  }
  const reasons=[];
  if(used.some(r=>r.pending))reasons.push('unfinished call');
  if(e.maxCalls<=used.length)reasons.push('task call limit reached');
  if(e.maxUSD&&remainingUSD<policy.perCallUSD)reasons.push('task USD budget exhausted');
  if(e.maxTokens&&(unknown||tokens>=e.maxTokens))reasons.push(unknown?'unknown task token usage':'task token budget exhausted');
  return {calls:used.length,remainingUSD,tokens,unknown,reasons};
}
function meter(file,policy,tasks,call,skipHooks){
  validate(policy,tasks);
  return async opts=>{
    const rows=ledger(file);
    assert(!(rows.length>=policy.maxCalls),'request call limit reached');
    assert(!rows.some(r=>r.limit&&r.usd>r.limit),'prior CLI cost exceeded call limit, review costs before starting a new request');
    const task=tasks.find(t=>t.id===opts.taskId);
    assert(!policy.localOnly&&!task?.execution?.localOnly,'local-only policy blocks model call');
    if(policy.perCallUSD)assert(balance(rows,policy)>=policy.perCallUSD,'insufficient USD budget for next call');
    const usage=taskUsage(rows,policy,task||{id:opts.taskId});
    assert(!usage.reasons.length,usage.reasons.join(', '));
    assert(!rows.some(r=>r.session===opts.session&&r.taskId!==opts.taskId),'session belongs to another task');
    const prior=rows.filter(r=>r.session===opts.session).reduce((v,r)=>v+(r.usd??r.limit??0),0);
    const {model,fresh}=route(policy,task,prior,opts.reason);
    const restart=opts.resume&&fresh;
    const session=restart?randomUUID():opts.session;
    const resume=!!opts.resume&&!restart;
    let input=opts.input;
    if(opts.resume){
      const data=JSON.parse(input);
      if(restart)input=JSON.stringify({...data,previous:opts.previous});
      else if(policy.context==='compact'){
        let feedback=data.feedback,acceptance;
        if(typeof feedback?.log==='string'&&feedback.log.length>1600)
          feedback={...feedback,log:feedback.log.slice(0,800)+'\n[…]\n'+feedback.log.slice(-800),truncated:true};
        try{acceptance=JSON.parse(data.prompt).acceptance;}catch{}
        input=JSON.stringify({files:data.files,acceptance,feedback,format:data.format});
      }
    }
    const limit=policy.perCallUSD;

    const entry={callId:randomUUID(),taskId:opts.taskId,session,resume,model,reason:opts.reason,time:new Date().toISOString(),
      inputBytes:Buffer.byteLength(input),limit,usd:null,ok:false,pending:true};
    const save=()=>fs.appendFileSync(file,JSON.stringify(entry)+'\n');
    const started=performance.now();
    // Record the full reservation synchronously before any parallel call can start.
    save();
    try{
      const result=await call({input,session,resume,model,limit,skipHooks,onCost:(n,metrics)=>{
        if(Number.isFinite(n)&&n>=0)entry.usd=n;
        if(metrics)entry.metrics=metrics;
      }});
      entry.ok=true;
      opts.selected?.(session);
      return result;
    }catch(error){
      entry.failure=/^AGT_CLI_[A-Z_]+$/.test(error?.code)?error.code:'CALL_FAILED';
      throw error;
    }finally{entry.durationMs=Math.round(performance.now()-started);entry.pending=false;entry.overLimit=!!limit&&entry.usd>limit;save();}
  };
}
module.exports={validate,ledger,balance,meter,taskUsage};
