const assert = require('assert/strict');

const DIFFICULTIES = ['simple', 'standard', 'complex'];
const MODELS = ['haiku', 'sonnet', 'opus'];
const RETRIES = ['resume', 'fresh', 'auto'];

function route(policy, task = {}, priorUSD = 0, reason) {
  const difficulty = task.difficulty === undefined ? 'standard' : task.difficulty;
  assert.ok(DIFFICULTIES.includes(difficulty), `invalid difficulty: ${difficulty}`);

  if(policy.retryByReason!==undefined){
    const rules=policy.retryByReason;
    assert(rules&&typeof rules==='object'&&!Array.isArray(rules)&&Object.entries(rules).every(([k,v])=>
      ['review','syntax','dependency','assertion','runtime'].includes(k)&&['fresh','resume'].includes(v)),'invalid retryByReason');
  }
  const retry = policy.retryByReason?.[reason] ?? (policy.retry === undefined ? 'resume' : policy.retry);
  assert.ok(RETRIES.includes(retry), `invalid retry: ${retry}`);

  let model;
  if (policy.models !== undefined) {
    assert.ok(!Array.isArray(policy.models) && policy.models !== null && typeof policy.models === 'object', 'models must be an object');
    for (const [key, value] of Object.entries(policy.models)) {
      assert.ok(DIFFICULTIES.includes(key), `invalid models key: ${key}`);
      assert.ok(MODELS.includes(value), `invalid models value for ${key}: ${value}`);
    }
    model = Object.hasOwn(policy.models, difficulty) ? policy.models[difficulty] : undefined;
  }

  let fresh;
  if (retry === 'fresh') {
    fresh = true;
  } else if (retry === 'auto') {
    const threshold = policy.freshAtUSD;
    assert.ok(
      typeof threshold === 'number' && Number.isFinite(threshold) && threshold > 0,
      `invalid freshAtUSD threshold: ${threshold}`
    );
    fresh = priorUSD >= threshold;
  } else {
    fresh = false;
  }

  return { model, fresh };
}

module.exports = { route };
