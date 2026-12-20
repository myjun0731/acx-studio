'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { estimate } = require('../../parallel-execution-optimizer/scripts/plan.cjs');

const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
const isAbs = (p) => path.win32.isAbsolute(p) || path.posix.isAbsolute(p);
const key = (f) => path.posix.normalize(f.trim().replace(/\\/g, '/')).replace(/^\.\//, '').toLowerCase();

function schedule(spec) {
  assert.ok(spec && typeof spec === 'object' && !Array.isArray(spec), 'spec must be an object');
  const { goal, repo, limit = 2, budget, tasks } = spec;
  assert.ok(typeof goal === 'string' && goal.trim() !== '', 'goal must be a nonempty string');
  assert.ok(typeof repo === 'string' && repo.trim() !== '' && isAbs(repo), 'repo must be an absolute path');
  assert.ok(Number.isInteger(limit) && limit >= 1 && limit <= 5, 'limit must be an integer 1..5');
  assert.ok(Array.isArray(tasks) && tasks.length > 0, 'tasks must be a nonempty array');

  const {validateRules,checkTask}=require('./criteria.cjs');
  const rules=validateRules(spec.rules);
  const seen = new Map();
  const mapped = tasks.map((t, i) => {
    assert.ok(t && typeof t === 'object' && !Array.isArray(t), `tasks[${i}] must be an object`);
    const { id, files, prompt, tokens, dependsOn = [] } = t;
    assert.ok(!(typeof id === 'string' && DEVICE.test(id.trim())), `tasks[${i}].id is a reserved Windows device name: ${id}`);
    assert.ok(typeof prompt === 'string' && prompt.trim() !== '', `tasks[${i}].prompt must be nonblank`);
    assert.ok(Array.isArray(files) && files.length > 0, `tasks[${i}].files must be a nonempty array`);
    checkTask(t,rules);
    files.forEach((f, j) => {
      assert.ok(typeof f === 'string' && f.trim() !== '', `tasks[${i}].files[${j}] must be a nonblank string`);
      const k = key(f);
      assert.ok(!seen.has(k), `duplicate output path "${f}" in tasks[${i}] (also in ${seen.get(k)})`);
      seen.set(k, `tasks[${i}]`);
    });
    return {
      id,
      tokens,
      dependsOn: Array.isArray(dependsOn) ? [...dependsOn] : dependsOn,
      reads: [],
      writes: [...files],
    };
  });

  const priority=new Map(tasks.map(t=>[t.id,t.priority??2]));
  mapped.sort((a,b)=>priority.get(a.id)-priority.get(b.id));
  return estimate({ limit, budget, tasks: mapped });
}

module.exports = { schedule };
