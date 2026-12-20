'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const json=f=>JSON.parse(fs.readFileSync(f,'utf8'));
function write(file,value){
  const tmp=file+'.'+randomUUID();
  fs.writeFileSync(tmp,value,{flag:'wx'});
  fs.renameSync(tmp,file);
}
function queue(root,tasks=[]){
  const file=path.join(root,'queue.json');
  const events=fs.existsSync(file)?json(file):[];
  const held=new Set();
  for(const e of events){
    assert(['hold','release'].includes(e.action),'invalid queue event');
    if(e.action==='hold')held.add(e.id);
    else held.delete(e.id);
  }
  const automatic=new Map();
  for(const {id} of tasks){
    const record=path.join(root,'job-'+id,'patch.json');
    if(!fs.existsSync(record))continue;
    const history=json(record).history,last=history.at(-1);
    if(history.length===2&&history.every(a=>a.phase==='failed')&&last.hash&&
       !events.some(e=>e.action==='release'&&e.id===id&&e.hash===last.hash)){
      automatic.set(id,last.hash);
      held.add(id);
    }
  }
  return {held,events,automatic,change(action,id){
    assert(held.has(id)===(action==='release'),'already in requested queue state');
    events.push({time:new Date().toISOString(),action,id,hash:automatic.get(id)});
    write(file,JSON.stringify(events,null,2));
  }};
}
const block=s=>String(s).split(/\r?\n/).map(line=>'    '+line).join('\n');
function brief(root,spec,plan,policy,required){
  const {held,events,automatic}=queue(root,spec.tasks);
  const rows=plan.waves.flatMap((wave,i)=>wave.map(id=>{
    const t=spec.tasks.find(x=>x.id===id);
    const file=path.join(root,'job-'+id,'patch.json');
    const state=fs.existsSync(file)?json(file):null;
    const a=state?.history.at(-1);
    const ext=path.extname(t.files[0]);
    assert(/^\.(py|java|js|cjs|mjs|ts)$/.test(ext),'unsupported extension');
    const test=id+ext;
    return {id,automatic:automatic.has(id),priority:t.priority??2,quality:t.quality||spec.rules?.quality,acceptance:t.acceptance,wave:i+1,held:held.has(id),session:state?.session,phase:a?.phase||'pending',
      local:!!(policy.localOnly||t.execution?.localOnly),files:t.files,dependsOn:t.dependsOn||[],
      test,testPresent:fs.existsSync(path.join(root,test)),prompt:t.prompt,skills:t.skillPlan||[],
      attempts:state?.history||[]};
  }));
  const next=rows.find(r=>r.phase!=='applied')?.wave;
  const lines=['# GPT 작업 계획과 검증 기록','',block(spec.goal),'',
    '예상 토큰 '+plan.tokens+' / '+plan.budget+' · 근거 승인 '+(required?'필수':'선택'),''];
  for(const r of rows){
    const a=r.attempts.at(-1);
    const label=r.automatic?'반복 실패 자동 보류':r.held?'보류':r.local?'모델 호출 차단':r.phase==='pending'?(r.wave===next?'현재 묶음':'선행 대기'):r.phase;
    lines.push('## '+r.wave+'단계 · '+r.id+' · '+label,'',
      '우선순위 P'+r.priority+' · 품질 기준 '+(r.quality||'별도 점수 없음'),'',
      '선행 작업 '+(r.dependsOn.join(', ')||'없음')+' · 검증 파일 '+r.test+(r.testPresent?' 준비됨':' 미준비'),'',
      '세션 '+(r.session||'미배정'),'','### Claude Code 구현 지시','',block(r.prompt),'',
      '변경 허용 경로','',block(r.files.join('\n')),'',
      '허용 경로 밖의 기존 동작을 보존하고 검증 기준을 변경하지 않는다.','');
    if(r.acceptance)lines.push('인수 조건','',block(r.acceptance.join('\n')),'');
    for(const s of r.skills)lines.push(block(s.role+' / '+s.skill+' / '+s.description),'');
    lines.push('### GPT 독립 검토','',
      '전체 diff와 변경 범위를 대조하고 정상 입력 및 반례의 기대값을 독립적으로 확인한다.','');
    if(!a)lines.push('검증 기록 없음','');
    for(const attempt of r.attempts){
      const v=attempt.verification||(!attempt.reviewed&&attempt.result);
      lines.push('#### 시도 '+attempt.round+' · '+attempt.phase,'',block(attempt.hash),'',
        '실행 검증 '+(!v?'미확인':v.pass?'통과':'실패'),'');
      if(v?.checks)lines.push('시험 단계 충족률 '+v.testScore+'%','');
      for(const c of v?.checks||[])lines.push('시험 '+c.stage+' · 기대 종료 '+c.expected+' · 실제 종료 '+c.actual+' · '+(c.pass?'통과':'실패'),'');
      if(v&&!v.pass)lines.push('실패 근거','',block(v.log||'출력 없음'),'');
      for(const e of attempt.evaluations||[]){
        lines.push('품질 평가 '+e.level+' · '+e.weighted+'점 · '+(e.pass?'통과':'미달 '+e.failures.join(', ')),'',
          ...(e.examples||[e.example]).map(x=>block('입력 '+x.input+' / 기대 '+x.expected+' / 실제 '+x.actual)),'');
      }
      if(attempt.reviewed)lines.push('반려 근거','',block(attempt.result.log),'');
      for(const old of attempt.previousApprovals||[])lines.push('롤백으로 만료된 승인 '+old.at,'',block(old.evidence),'',block(old.counterexample),'');
      if(attempt.approval)lines.push((attempt.reviewed?'반려로 만료된 승인 ':'승인 기록 ')+attempt.approval.at,'',block(attempt.approval.evidence),'',
        '검토한 반례','',block(attempt.approval.counterexample),'');
    }
  }
  if(events.length)lines.push('## 작업 큐 변경','',block(events.map(e=>[e.time,e.id,e.action].join(' ')).join('\n')),'');
  write(path.join(root,'brief.md'),lines.join('\n'));
  return {required,rows:rows.map(({attempts,...r})=>({...r,rounds:attempts.length,hash:attempts.at(-1)?.hash}))};
}
module.exports={queue,brief};
