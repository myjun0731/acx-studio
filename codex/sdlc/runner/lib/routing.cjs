'use strict'
const { detect } = require('./project.cjs')

// Explicit intent outranks repository hints. Never run project code to select skills.
const rules = [
  ['data-db:postgres-patterns', /postgres|포스트그레/i],
  ['data-db:sql-optimization-patterns', /slow quer|query optim|쿼리.{0,8}(느|최적)|느린 쿼리/i],
  ['lang-toolkit:mybatis-patterns', /mybatis|마이바티스/i],
  ['lang-toolkit:nestjs-patterns', /nest\.?js/i],
  ['lang-toolkit:django-celery', /celery/i],
  ['qa:browser-qa', /browser|playwright|브라우저/i],
  ['arch:api-design', /rest(?:ful)?\b|api.{0,8}(design|설계)/i],
  ['infra-devops:docker-patterns', /docker|도커/i],
  ['build:git-workflow', /git.{0,12}(branch|브랜치)/i],
  ['core:config-health', /hook wiring|훅 연결/i],
  ['lang-toolkit:python-testing', /pytest|python test/i],
]

function route(root, request, step, tasks = []) {
  const hints = []
  for (const [skill, intent] of rules) {
    if (intent.test(request)) hints.push({ skill, reason: 'request' })
  }
  const stage = { test: 'qa:test-driven-development', review: 'qa:verification-before-completion' }[step]
  if (stage) hints.unshift({ skill: stage, reason: step })
  if (tasks.length > 1 && tasks.some(t => t.dependsOn?.length)) {
    hints.unshift({ skill: 'agentic:team-agent-orchestration', reason: 'dependent tasks' })
  }
  const files = tasks.flatMap(t => t.files || [])
  if (files.some(f => /\.py$/i.test(f))) hints.push({ skill: 'lang-toolkit:python-patterns', reason: 'Python targets' })
  if (files.some(f => /\.tsx?$/i.test(f))) hints.push({ skill: 'lang-toolkit:typescript-patterns', reason: 'TypeScript targets' })
  for (const { skill, marker } of detect(root, files).stacks) {
    if (skill && !hints.some(h => h.skill === skill)) hints.push({ skill, reason: marker })
  }
  return hints.slice(0, 3)
}

module.exports = { route }
