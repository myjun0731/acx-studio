'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawnSync,execFileSync}=require('node:child_process');
function inspect(repo){
  const files=execFileSync('git',['ls-files','-z'],{cwd:repo,encoding:'utf8',maxBuffer:8<<20}).split('\0').filter(Boolean);
  const markers=['package.json','tsconfig.json','pyproject.toml','pom.xml','build.gradle','build.gradle.kts','requirements.txt','package-lock.json','pnpm-lock.yaml','yarn.lock'];
  const manifests=files.filter(f=>markers.includes(path.basename(f)));
  const stack={},roots=new Set();
  for(const f of files){
    roots.add(f.includes('/')?f.split('/')[0]:'(root)');
    const ext=path.extname(f);
    if(['.js','.mjs','.cjs','.ts','.tsx','.py','.java'].includes(ext))stack[ext]=(stack[ext]||0)+1;
  }
  return {tracked:files.length,roots:[...roots],stack,manifests};
}
function directory(root,cwd){
  assert(typeof cwd==='string'&&cwd,'invalid cwd');
  let dir=root;
  if(cwd!=='.')for(const part of cwd.split('/')){
    assert(part&&!/[\\:\0]/.test(part)&&!/[. ]$/.test(part),'invalid cwd');
    dir=path.join(dir,part);
    assert(fs.lstatSync(dir).isDirectory(),'expected real directory');
  }
  return dir;
}
function validateCommands(repo,commands){
  assert(Array.isArray(commands)&&commands.length&&commands.length<=12,'expected project commands');
  const root=fs.realpathSync.native(repo);
  return commands.map(entry=>{
    const {cwd,argv}=Array.isArray(entry)?{cwd:'.',argv:entry}:entry||{};
    const dir=directory(root,cwd);
    assert(Array.isArray(argv)&&argv.length&&argv.every(s=>typeof s==='string'&&!s.includes('\0'))&&argv[0].trim(),'invalid command');
    return {cwd,argv,dir};
  });
}
function project(repo,commands){
  const steps=[];
  for(const {cwd,argv:[cmd,...args],dir} of validateCommands(repo,commands)){
    assert.equal(directory(fs.realpathSync.native(repo),cwd),dir);
    const r=spawnSync(cmd,args,{cwd:dir,windowsHide:true,shell:false,timeout:120000,maxBuffer:2<<20,encoding:'utf8'});
    const pass=!r.error&&r.status===0;
    steps.push({cwd,cmd,pass,exit:r.status,log:[r.stdout,r.stderr,r.error?.message].filter(Boolean).join('\n').slice(-4000)});
    if(!pass)return {pass:false,steps};
  }
  return {pass:true,steps};
}
module.exports={inspect,project,validateCommands};
