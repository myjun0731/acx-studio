'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const {claude}=require('./dispatch.cjs');
const {commands}=require('./profiles.cjs');
const {diff}=require('./diff.cjs');
const {compile}=require('./batch.cjs');
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const read=p=>fs.readFileSync(p,'utf8');
function snapshot(repo,f){
  let p=repo;
  for(const part of f.split('/')){
    p=path.join(p,part);
    const s=fs.lstatSync(p,{throwIfNoEntry:false});
    if(!s)return null;
    assert(!s.isSymbolicLink(),'linked path');
    if(p===path.join(repo,f))assert(s.isFile()&&s.nlink===1&&s.size<=100000,'invalid source');
    else assert(s.isDirectory());
  }
  const b=fs.readFileSync(p),text=b.toString('utf8');
  assert(!text.includes('\0')&&Buffer.from(text).equals(b),'expected UTF-8 text');
  return text;
}
function prepare(dir){
  const spec=JSON.parse(read(path.join(dir,'request.json')));
  const {repo,files,prompt}=spec;
  assert(path.isAbsolute(repo)&&typeof prompt==='string'&&prompt.trim());
  assert(Array.isArray(files)&&files.length&&files.length<=12);
  const ext=path.extname(files[0]);
  assert(files.every(f=>typeof f==='string'&&/^(?:[\w-]+\/)*[A-Za-z_][\w-]*\.(java|py|js|cjs|mjs|ts)$/.test(f)&&
    path.extname(f)===ext&&!f.split('/').some(s=>/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s))));
  const checkName='Check'+ext;
  assert.equal(new Set([...files,checkName].map(f=>f.toLowerCase())).size,files.length+1,'duplicate or reserved path');
  const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim();
  const root=fs.realpathSync.native(repo);
  assert.equal(path.relative(root,fs.realpathSync.native(git('rev-parse','--show-toplevel'))),'');
  const check=read(path.join(dir,checkName));
  assert(check.trim());
  const id=hash([spec,root,git('rev-parse','HEAD'),check]);
  const current=()=>files.map(f=>snapshot(root,f));
  return {dir,root,files,prompt,ext,checkName,check,id,current,reviewRequired:spec.reviewRequired||!!spec.quality,quality:spec.quality,workflow:spec.workflow,minExamples:spec.minExamples};
}
function verify({files,ext,checkName,check,inputs=[]},sources){
  const extra=inputs.filter(([f])=>ext!=='.java'||f.endsWith('.java'));
  files=files.concat(extra.map(([f])=>f));
  sources=sources.concat(extra.map(([,s])=>s));
  assert(extra.every(([f])=>/^(?:[\w-]+\/)*[A-Za-z_][\w-]*\.(java|py|js|cjs|mjs|ts)$/.test(f)),'invalid dependency');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'agt-check-'));
  try{
    files.forEach((f,i)=>{
      const dest=path.join(tmp,f);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.writeFileSync(dest,sources[i],{flag:'wx'});
    });
    if(ext==='.java')return compile(tmp,files,check);
    fs.writeFileSync(path.join(tmp,checkName),check,{flag:'wx'});
    for(const [cmd,...args] of commands(ext,files)){
      const r=spawnSync(cmd,args,{cwd:tmp,env:{...process.env,TMPDIR:tmp,TEMP:tmp,TMP:tmp},encoding:'utf8',timeout:30000,maxBuffer:65536,windowsHide:true});
      if(r.error)throw r.error;
      if(r.status!==0)return {pass:false,exitCode:r.status,log:(r.stderr+r.stdout).slice(0,4000)};
    }
    return {pass:true};
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}

function evaluate(ctx,before,after){
  if(!ctx.workflow)return verify(ctx,after);
  const mode=ctx.workflow,checks=[];
  if(mode!=='feature'){
    assert(['bugfix','refactor'].includes(mode),'unknown workflow');
    assert(before.every(s=>s!==null),'baseline requires existing sources');
    const old=verify(ctx,before);
    const expected=mode==='bugfix'?42:0;
    const actual=old.pass?0:old.exitCode;
    const pass=actual===expected&&(ctx.ext!=='.java'||old.cmd==='java');
    checks.push({stage:'baseline',expected,actual,pass});
    if(!pass)return {pass:false,checks,log:'Unexpected baseline exit '+actual+', expected '+expected+'\n'+(old.log||'')};
  }
  const result=verify(ctx,after);
  checks.push({stage:'candidate',expected:0,actual:result.pass?0:result.exitCode,pass:result.pass});
  return {...result,checks};
}
function transition(ctx,source,target){
  const {root,files,current}=ctx;
  const now=current();
  const allowed=(v,i)=>v===source[i]||v===target[i];
  assert(now.every(allowed),'conflicting local edits');
  files.forEach((f,i)=>{
    const old=snapshot(root,f);
    assert(allowed(old,i),'concurrent edit');
    if(old===target[i])return;
    const dest=path.join(root,f);
    if(target[i]===null)return fs.unlinkSync(dest);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    if(old===null)return fs.writeFileSync(dest,target[i],{flag:'wx'});
    const tmp=dest+'.'+randomUUID();
    fs.writeFileSync(tmp,target[i],{flag:'wx',mode:fs.statSync(dest).mode});
    try{
      assert(snapshot(root,f)===old,'concurrent edit');
      fs.renameSync(tmp,dest);
    }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
  });
  assert(hash(current())===hash(target),'post-write conflict');
}
function proposalHash(state,attempt){
  return hash([state.id,attempt.session||state.session,state.before,attempt.round,attempt.after]);
}
async function execute(ctx,action,token,call,skipHooks){
  const {dir,files,current,id,prompt}=ctx;
  const record=path.join(dir,'patch.json');
  const state=fs.existsSync(record)?JSON.parse(read(record)):{id,before:current(),session:randomUUID(),history:[]};
  const {before,history,session}=state;
  const save=()=>{
    const latest=state.history.at(-1);
    (state.events??=[]).push({time:new Date().toISOString(),action,round:latest.round,phase:latest.phase,hash:latest.hash});
    fs.writeFileSync(record+'.tmp',JSON.stringify(state,null,2));
    fs.renameSync(record+'.tmp',record);
  };
  assert(state.id===id,'changed request, HEAD or check');
  let a=history.at(-1);
  const digest=r=>proposalHash(state,r);
  if(a){
    assert(a.hash===digest(a),'modified proposal');
    if(action!=='status')assert(token===a.hash,'review hash mismatch');
  }else assert(action==='propose','missing proposal');
  const unchanged=()=>assert(prepare(dir).id===id&&hash(current())===hash(before),'changed baseline');
  if(action==='rollback'){
    assert(['applying','applied','reverting'].includes(a.phase));
    a.phase='reverting';save();
    transition(ctx,a.after,before);
    if(a.approval){
      (a.previousApprovals??=[]).push(a.approval);
      delete a.approval;
    }
    a.phase='passed';save();
  }else if(action==='integrate'){
    assert(['passed','applying'].includes(a.phase),'verification required');
    if(ctx.reviewRequired)assert(a.approval?.hash===a.hash,'approval required');
    if(a.phase==='passed')unchanged();
    a.phase='applying';save();
    try{transition(ctx,before,a.after);}
    catch(e){
      a.phase='reverting';save();
      transition(ctx,a.after,before);
      a.phase='passed';save();
      throw e;
    }
    a.phase='applied';save();
  }else if(action!=='status'){
    unchanged();
    if(action==='approve'||action==='assess'){
      assert(a.phase==='passed'&&a.result?.pass&&!a.approval,'verified unapproved proposal required');
      const review=JSON.parse(read(path.join(dir,'review.json')));
      const {hash:reviewHash,evidence,counterexample}=review;
      assert.equal(reviewHash,a.hash,'stale review evidence');
      for(const s of [evidence,counterexample])assert(typeof s==='string'&&s.trim()&&s.length<=4000,'review evidence and counterexample required');
      if(ctx.quality||action==='assess'){
        a.assessment=require('./criteria.cjs').assess(ctx.quality,review,ctx.minExamples);
        if(ctx.workflow){
          assert.equal(a.result.testScore,100,'workflow checks incomplete');
          a.assessment.testScore=a.result.testScore;
        }
        const evaluation={...a.assessment,evidence,counterexample};
        const last=a.evaluations?.at(-1);
        if(action==='approve'&&last)assert.equal(hash(last),hash(evaluation),'review changed since assessment, assess again');
        if(!last||hash(last)!==hash(evaluation))(a.evaluations??=[]).push(evaluation);
      }
      if(action==='approve'){
        if(ctx.quality)assert(a.assessment.pass,'quality gate failed');
        a.approval={hash:a.hash,evidence,counterexample,at:new Date().toISOString()};
      }
    }else if(action==='reject'){
      assert(['review','passed','failed'].includes(a.phase));
      const log=read(path.join(dir,'feedback.txt')).trim();
      assert(log&&log.length<=4000,'expected 1..4000 characters of review evidence');
      if(a.result&&!a.verification)a.verification=a.result;
      a.reviewed=true;a.result={pass:false,log};
      a.phase='failed';
    }else if(action==='verify'){
      assert(a.phase==='review');
      a.result=evaluate(ctx,before,a.after);
      if(a.result.checks){
        const planned=ctx.workflow==='feature'?1:2;
        a.result.testScore=100*a.result.checks.filter(c=>c.pass).length/planned;
      }
      unchanged();
      a.phase=a.result.pass?'passed':'failed';
    }else{
      assert(action==='propose'?!a:action==='retry'&&a?.phase==='failed'&&history.length<3,'invalid proposal stage');
      const {diagnose,fixes}=require('./strategy.cjs');
      const feedback=a?{...a.result,strategy:fixes[diagnose(a)]}:undefined;
      const input=JSON.stringify({prompt,files,before,feedback,
        format:'Return content as a JSON string encoding an array of complete source strings in files order. No fences.'});
      let selected=session;
      const after=JSON.parse(await call({input,session,resume:!!a,reason:a?diagnose(a):undefined,skipHooks,previous:a?.after,
        taskId:path.basename(dir).replace(/^job-/,''),selected:s=>{selected=s;}}));
      assert(Array.isArray(after)&&after.length===files.length&&after.every(s=>typeof s==='string'&&s.trim()&&!s.includes('\0')&&Buffer.byteLength(s)<=100000&&Buffer.from(s).toString()===s));
      assert(hash(after)!==hash(before),'no changes');
      unchanged();
      state.session=selected;
      a={round:history.length+1,after,phase:'review',session:selected};
      a.hash=digest(a);
      history.push(a);
    }
    save();
  }
  return {phase:a.phase,hash:a.hash,result:a.result,assessment:a.assessment,diff:diff(files,before,a.after)};
}
async function run(dirs,action,token,call=claude,skipHooks=false,inputs=[]){
  assert(dirs.length>=1&&dirs.length<=(action==='propose'?5:1));
  const contexts=dirs.map(d=>({...prepare(d),inputs}));
  const claimed=new Set(),locks=[];
  try{
    for(const c of contexts){
      for(const f of c.files){
        const key=path.join(c.root,f).toLowerCase();
        assert(!claimed.has(key),'overlapping targets');
        claimed.add(key);
      }
      const lock=path.join(c.dir,'.patch.lock');
      fs.writeFileSync(lock,String(process.pid),{flag:'wx'});
      locks.push(lock);
    }
    if(['integrate','rollback'].includes(action)){
      const lock=path.join(contexts[0].root,'.agt-patch.lock');
      fs.writeFileSync(lock,String(process.pid),{flag:'wx'});
      locks.push(lock);
    }
    const results=await Promise.allSettled(contexts.map(c=>execute(c,action,token,call,skipHooks)));
    for(const r of results)if(r.status==='rejected')throw r.reason;
    return results.map(r=>r.value);
  }finally{for(const lock of locks)fs.unlinkSync(lock);}
}
module.exports={run,snapshot,evaluate,verify,transition,prepare,proposalHash};
if(require.main===module){
  const [action,...args]=process.argv.slice(2);
  const skip=args.at(-1)==='--skip-hooks';
  if(skip)args.pop();
  const token=['propose','status'].includes(action)?undefined:args.pop();
  run(args,action,token,claude,skip).then(results=>results.forEach(({diff,...r},i)=>{
    console.log(args[i],diff,JSON.stringify(r));
    if(action==='verify'&&r.phase==='failed')process.exitCode=2;
  })).catch(e=>{console.error(e.message);process.exitCode=1;});
}
