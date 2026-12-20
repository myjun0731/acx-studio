'use strict';
const assert=require('node:assert/strict'),path=require('node:path');
const levels=['standard','high','strict'];
// The agentic plugin must work without the separate SDLC plugin.
const thresholds=[[75,60],[85,70],[92,80]];
function validateRules(rules={}){
  assert(rules&&typeof rules==='object'&&!Array.isArray(rules),'invalid rules');
  for(const key of Object.keys(rules))assert(['quality','maxFiles','extensions','minExamples'].includes(key),'unknown rule '+key);
  if('quality' in rules)assert(levels.includes(rules.quality),'invalid quality');
  if('minExamples' in rules)assert(Number.isInteger(rules.minExamples)&&rules.minExamples>=1&&rules.minExamples<=10&&rules.quality,'minExamples needs project quality and 1..10');
  if('maxFiles' in rules)assert(Number.isInteger(rules.maxFiles)&&rules.maxFiles>=1&&rules.maxFiles<=12,'maxFiles 1..12');
  if('extensions' in rules)assert(Array.isArray(rules.extensions)&&rules.extensions.length&&
    rules.extensions.every(x=>['.js','.cjs','.mjs','.ts','.py','.java'].includes(x)),'invalid extensions');
  return rules;
}
function checkTask(t,rules={}){
  if(t.minExamples!==undefined)assert((t.quality||rules.quality)&&Number.isInteger(t.minExamples)&&t.minExamples>=1&&t.minExamples<=10,'minExamples needs quality and 1..10');
  if(rules.minExamples&&t.minExamples!==undefined)assert(t.minExamples>=rules.minExamples,'cannot lower project minExamples');
  if(t.workflow!==undefined)assert(['feature','bugfix','refactor'].includes(t.workflow),'unknown workflow');
  assert(t.files.length<=(rules.maxFiles??12),'too many files for task '+t.id);
  if(rules.extensions)assert(t.files.every(f=>rules.extensions.includes(path.extname(f))),'extension outside rules');
  if(t.priority!==undefined)assert(Number.isInteger(t.priority)&&t.priority>=1&&t.priority<=3,'priority 1..3');
  if(t.quality!==undefined)assert(levels.includes(t.quality)&&levels.indexOf(t.quality)>=levels.indexOf(rules.quality),'invalid or weaker quality');
  if(t.acceptance!==undefined)assert(Array.isArray(t.acceptance)&&t.acceptance.length&&t.acceptance.every(s=>typeof s==='string'&&s.trim()&&s.length<=1000),'invalid acceptance');
}
function assess(level,review,minExamples=1){
  assert(levels.includes(level),'set task quality before starting');
  const [target,floor]=thresholds[levels.indexOf(level)];
  const {scores,example}=review;
  const fields=['correctness','regression','maintainability'];
  const values=fields.map(k=>scores?.[k]);
  assert(values.every(v=>Number.isInteger(v)&&v>=0&&v<=100),'expected integer scores 0..100');
  assert([example?.input,example?.expected,example?.actual].every(s=>typeof s==='string'&&s.trim()&&s.length<=2000),'counterexample requires input, expected and actual');
  const extra=review.additionalExamples??[];
  assert(Array.isArray(extra)&&extra.length<10&&extra.length+1>=minExamples,'insufficient or excessive counterexamples');
  const examples=[example,...extra].map(e=>{
    assert([e?.input,e?.expected,e?.actual].every(s=>typeof s==='string'&&s.trim()&&s.length<=2000),'invalid counterexample');
    return {input:e.input,expected:e.expected,actual:e.actual};
  });
  assert(new Set(examples.map(e=>e.input.trim())).size===examples.length,'duplicate counterexample input');
  const total=values[0]*50+values[1]*30+values[2]*20;
  const failures=fields.filter((k,i)=>values[i]<floor);
  if(total<target*100)failures.push('weighted-score');
  if(examples.some(e=>e.expected!==e.actual))failures.push('counterexample');
  return {level,target,floor,weighted:total/100,scores:Object.fromEntries(fields.map((k,i)=>[k,values[i]])),
    example:examples[0],examples,failures,pass:!failures.length};
}
function inherit(base,child={}){
  validateRules(base);
  assert(child&&typeof child==='object'&&!Array.isArray(child),'invalid rules');
  const out=validateRules({...base,...child});
  if(base.quality)assert(levels.indexOf(out.quality)>=levels.indexOf(base.quality),'cannot lower inherited quality');
  if(base.minExamples)assert(out.minExamples>=base.minExamples,'cannot lower inherited minExamples');
  if(base.maxFiles)assert(out.maxFiles<=base.maxFiles,'cannot raise inherited file limit');
  if(base.extensions)assert(out.extensions.every(x=>base.extensions.includes(x)),'cannot widen inherited extensions');
  return out;
}
module.exports={validateRules,checkTask,assess,inherit};
