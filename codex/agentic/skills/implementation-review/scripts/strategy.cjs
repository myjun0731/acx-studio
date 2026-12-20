'use strict';
function diagnose(a){
  if(!a||a.phase!=='failed')return null;
  const log=a.result?.log||'';
  if(a.reviewed)return 'review';
  if(/SyntaxError|IndentationError|\.java:\d+: error: .*expected|error TS1005:/i.test(log))return 'syntax';
  if(/MODULE_NOT_FOUND|ModuleNotFoundError|Cannot find module/i.test(log))return 'dependency';
  if(/AssertionError|ERR_ASSERTION|expected/i.test(log))return 'assertion';
  return 'runtime';
}
const fixes={
  syntax:'첫 구문 오류를 수정하고 구문 검사를 다시 통과하도록 한다.',
  dependency:'누락된 모듈과 선행 작업의 내보내기 형식을 대조한다.',
  assertion:'실패한 입력에서 기대값과 실제값의 차이를 바로잡는다.',
  runtime:'실패한 실행 경로를 최소 입력으로 재현하고 원인을 수정한다.',
  review:'검토자가 제시한 반례를 해결하고 기존 동작을 유지한다.'
};
function roles(task){
  const skills=role=>(task.skillPlan||[]).filter(s=>s.role===role).map(s=>s.skill);
  return {reviewer:{agent:'GPT',skills:skills('GPT'),duties:['분석','반례 검토','독립 시험','통합 판단']},
    implementer:{agent:'Claude Code',skills:skills('Claude Code'),duties:['지정 파일 구현','수정 근거 제출']}};
}
module.exports={diagnose,fixes,roles};
