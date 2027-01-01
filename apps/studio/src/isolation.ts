import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
export function identity(root:string){
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)))
 function git(...args:string[]){
  return execFileSync('git',['-C',root,...args],{env,encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trimEnd()
 }
 const real=fs.realpathSync.native(root)
 if(!fs.lstatSync(path.join(root,'.git')).isFile())throw Error('L4는 별도 Git 작업 트리 필요')
 const [top,dir,common,head]=git('rev-parse','--path-format=absolute','--show-toplevel','--git-dir','--git-common-dir','HEAD').split(/\r?\n/)
 const local=fs.realpathSync.native(dir), shared=fs.realpathSync.native(common)
 const branch=git('symbolic-ref','HEAD')
 const registered=git('worktree','list','--porcelain','-z').split('\0\0').some(record=>{
  const [line,h,b]=record.split('\0')
  if(h!=='HEAD '+head||b!=='branch '+branch||!line.startsWith('worktree '))return false
  try{return !path.relative(real,fs.realpathSync.native(line.slice(9)))}
  catch{return false}
 })
 if(path.relative(real,fs.realpathSync.native(top))||path.relative(path.dirname(local),path.join(shared,'worktrees'))||!registered)
   throw Error('등록된 격리 작업 트리 필요')
 return {real,local,shared,head,branch}
}
