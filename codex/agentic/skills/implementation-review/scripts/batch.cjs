'use strict';
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {randomUUID,createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const assert=require('node:assert/strict');
const {claude}=require('./dispatch.cjs');
const read=f=>fs.readFileSync(f,'utf8');
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim();
function base({repo,tree,files,prompt}){
  assert(typeof prompt==='string'&&prompt.trim());
  assert(Array.isArray(files)&&files.length>=2&&files.length<=12);
  assert(files.every(f=>typeof f==='string'&&/^(?:[\w-]+\/)*[A-Za-z_]\w*\.java$/.test(f)&&
    !f.split('/').some(s=>/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s))));
  const names=files.map(f=>path.basename(f).toLowerCase());
  assert.equal(new Set([...names,'check.java']).size,files.length+1,'duplicate or reserved class');
  const roots=[repo,tree].map(d=>{
    assert(path.isAbsolute(d));
    const real=fs.realpathSync.native(d);
    assert.equal(real,fs.realpathSync.native(git(d,'rev-parse','--show-toplevel')));
    return real;
  });
  assert.notEqual(roots[0].toLowerCase(),roots[1].toLowerCase());
  const info=roots.map(d=>[fs.realpathSync.native(git(d,'rev-parse','--path-format=absolute','--git-common-dir')),git(d,'rev-parse','HEAD')]);
  assert.deepEqual(info[0],info[1],'different repository or HEAD');
  for(const d of roots){
    assert(!git(d,'ls-files','--',...files),'tracked target');
    assert(!git(d,'ls-tree','-r','--name-only','HEAD','--',...files),'target already in HEAD');
  }
  return info[0][1];
}
function empty(root,files){
  for(const f of files){
    let dir=root;
    for(const part of f.split('/').slice(0,-1)){
      dir=path.join(dir,part);
      const stat=fs.lstatSync(dir,{throwIfNoEntry:false});
      assert(!stat||stat.isDirectory()&&!stat.isSymbolicLink(),'invalid parent');
    }
    assert(!fs.lstatSync(path.join(root,f),{throwIfNoEntry:false}),'target exists '+f);
  }
}
function add(root,files,contents){
  empty(root,files);
  const made=[];
  try{
    files.forEach((f,i)=>{
      const dest=path.join(root,f);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.writeFileSync(dest,contents[i],{flag:'wx'});
      made.push(dest);
    });
  }catch(e){for(const f of made)fs.unlinkSync(f);throw e;}
}
function compile(root,files,check){
  const out=fs.mkdtempSync(path.join(os.tmpdir(),'agt-java-'));
  try{
    fs.writeFileSync(path.join(out,'Check.java'),check);
    for(const [cmd,...args] of [['javac','-proc:none','-encoding','UTF-8','-cp',out,'-d',out,...files,path.join(out,'Check.java')],['java','-cp',out,'Check']]){
      const r=spawnSync(cmd,args,{cwd:root,env:{...process.env,TMPDIR:out,TEMP:out,TMP:out},encoding:'utf8',timeout:30000,maxBuffer:65536,windowsHide:true});
      if(r.error)throw r.error;
      const log=(r.stdout+r.stderr).slice(0,4000);
      if(r.status!==0)return {pass:false,cmd,log,exitCode:r.status};
      if(cmd==='java')return {pass:true,cmd,log};
    }
  }finally{fs.rmSync(out,{recursive:true,force:true});}
}
async function run(dir,action,token,skipHooks=false,call=claude,inspect=base){
  const file=path.join(dir,'batch.json');
  const spec=JSON.parse(read(path.join(dir,'request.json')));
  const check=read(path.join(dir,'Check.java'));
  const {repo,tree,files,prompt}=spec;
  const key=()=>hash([spec,check,inspect(spec)]);
  const id=key();
  const state=fs.existsSync(file)?JSON.parse(read(file)):{id,session:randomUUID(),history:[]};
  assert.equal(state.id,id,'request, tests or HEAD changed');
  const last=state.history.at(-1);
  const digest=a=>hash([id,state.session,a.round,a.contents]);
  if(last)assert(last.hash===token&&token===digest(last),'review hash mismatch');
  const clean=()=>{
    assert.equal(key(),id);
    for(const root of [repo,tree])empty(root,files);
  };
  clean();
  if(action==='propose'||action==='retry'){
    if(action==='propose')assert(!last);
    else assert(last?.result?.pass===false&&last.round<3,'retry unavailable');
    const input=JSON.stringify({prompt,files,feedback:last?.result,
      format:'Return content as a JSON string encoding an array of complete Java source strings in files order. No fences.'});
    const contents=JSON.parse(await call({input,session:state.session,resume:!!last,skipHooks}));
    assert(Array.isArray(contents)&&contents.length===files.length&&contents.every(s=>typeof s==='string'&&s.trim()&&!s.includes('\0')&&s.length<=100000));
    const a={round:state.history.length+1,contents};
    a.hash=digest(a);
    state.history.push(a);
  }else if(action==='verify'){
    assert(last&&!last.result);
    add(tree,files,last.contents);
    try{last.result=compile(tree,files,check);}
    finally{
      files.forEach((f,i)=>assert.equal(read(path.join(tree,f)),last.contents[i],'source changed during verification'));
      for(const f of files)fs.unlinkSync(path.join(tree,f));
    }
    clean();
  }else if(action==='integrate'){
    assert(last?.result?.pass&&!last.applied);
    add(repo,files,last.contents);
    last.applied=true;
  }else throw Error('unknown action');
  const a=state.history.at(-1);
  fs.writeFileSync(file+'.tmp',JSON.stringify(state,null,2));
  fs.renameSync(file+'.tmp',file);
  const diff=files.map((f,i)=>{
    const lines=a.contents[i].replace(/\n$/,'').split('\n');
    return ['--- /dev/null','+++ b/'+f,'@@ -0,0 +1,'+lines.length+' @@',...lines.map(l=>'+'+l),...(a.contents[i].endsWith('\n')?[]:['\\ No newline at end of file'])].join('\n');
  }).join('\n');
  return {hash:a.hash,round:a.round,result:a.result,applied:a.applied,diff};
}
module.exports={run,base,empty,compile};
if(require.main===module){
  const [dir,action,...args]=process.argv.slice(2);
  const lock=path.resolve(dir,'.batch.lock');
  fs.writeFileSync(lock,String(process.pid),{flag:'wx'});
  run(path.resolve(dir),action,args[0],args.includes('--skip-hooks')).then(r=>{
    console.log(r.diff);
    console.log(JSON.stringify({...r,diff:undefined}));
    if(action==='verify'&&!r.result.pass)process.exitCode=2;
  }).catch(e=>{console.error(e.message);process.exitCode=1;}).finally(()=>fs.unlinkSync(lock));
}
