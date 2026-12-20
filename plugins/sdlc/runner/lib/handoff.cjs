'use strict'
// Session delegation (design D5): the Node runner cannot call the Codex session model, so for a `session` step it writes
// an instruction file .sdlc/<slug>/run/handoff/<step>.md and stops with exit 3. The session does the work, writes
// run/handoff/<step>.result.json (stage-result.schema.json) and calls `acx resume <slug>`, which validates and records it.
const fs = require('node:fs')
const path = require('node:path')
const state = require('./state.cjs')
const { AcxError, writeAtomic, readJson } = require('./util.cjs')

const STEP_GUIDE = {
  implement: 'Do not delete, skip or weaken existing tests: a removed test fails the test gate unless the analysis names it in its preservation conditions (KEEP), which needs a re-approval. Implement the tasks of 02-tasks.json whose kind is edit and executor is workflow (only the ids in args.only when given), wave by wave in dependsOn order. Run args.checkpointCmd once before the first edit (baseline) and after each wave; count only failures the baseline did not have, and stop the later waves when a checkpoint fails (stopReason "checkpoint-failed"). Run every command through `acx guard -- <command>` first and do not run it unless the exit code is 0. Do not commit. Then write the step record <args.dir>/03-implementation.md as Markdown in the language of the analysis (if it exists, append a section for this round): summary (counts of done/partial/failed, build result), per-task table (ID, title, status, changed files, notes), deviations from the design, build log summary. Put its path in artifacts [{"path": "<args.dir>/03-implementation.md", "kind": "report"}]; the report step reads it.',
  test: 'Run the test step in args.mode. full: plan test units from the acceptance criteria of the analysis: one unit per test case with an id TC-01, TC-02, ... and the AC ids it covers; start every test name with its TC id (for example test(\'TC-03 rejects an empty name\', ...)); write the new tests, then run args.testCmd. Return testPlan: {"units": [{"id": "TC-03", "ac": ["AC-001-2"], "testFile": "test/x.test.js"}]} (every AC needs a unit, except an AC that no automated test can check - the commit\'s contents, running the test command itself, a review checklist: put it under testPlan.checks [{"ac": ["AC-010-3"], "how": "review"|"commit"|"manual", "reason": "..."}] and never write a test that runs git or the test command).  A new test must fail without the change; a unit that checks behaviour which already worked gets "behaviour": "existing" and must pass on both sides. verify: run args.testCmd only (testPlan may be left out). After you resume, the runner runs the test gate itself (test counts at baseRef, AC links, fail -> pass) and writes trace.json. Report passed, planFailed, writeFailed, partialWrite, writeErrors and testFiles. A failure caused by the environment (missing tool, network) is stopReason "env". Run every command through `acx guard -- <command>` first. Then write the step record <args.dir>/04-test.md as Markdown in the language of the analysis (if it exists, append a section for this round): summary (pass/fail, total and failed counts, fix rounds), AC coverage table (AC → TC → test file → result), failure and fix history per round, remaining failures with the cause, and the reason for any test that was changed. Put its path in artifacts [{"path": "<args.dir>/04-test.md", "kind": "report"}]; the report step reads it.',
  review: 'Confirm every AC that trace.json marks manual (status manual) and say in the review record whether each holds. args.reviewMode single means one reviewer (no cross review available): say so in the review record. Review the change from args.baseRef to the working tree: correctness, security and the acceptance criteria. Leave generated and vendored files (lockfiles, node_modules/, vendor/, *.min.js, *.map) out of the general review but give their names to the security review. When you fix findings, change only files of the tasks in 02-tasks.json: a finding in a file outside them, one the analysis puts out of scope or under KEEP, or a secret or local settings file is reported, not changed. Report unresolvedHigh (open findings of high or critical) and testsPass. Then write the step record <args.dir>/05-review.md as Markdown in the language of the analysis (if it exists, append a section for this round): summary (counts per severity, fixed and unresolved, retest result), findings table (severity, location, content, action), unresolved findings with recommendations, low findings; say whether the review was single or cross. Put its path in artifacts [{"path": "<args.dir>/05-review.md", "kind": "report"}]; the report step reads it.',
  report: 'Write REPORT.md in the run directory from args.outcome and the history: result, the requirement traceability (unmet ACs), remaining risks. Report written true and path.',
}

const PHASE = { analyze: 'analysis', design: 'design', implement: 'implementation', test: 'test', review: 'review', report: 'report' }

// analyze and design (M3b): the document format and criteria of the Claude Workflows (constants.json authoring), the task
// type checks of agt workflows.cjs, and the self-scoring the runner replaces with the other model's scores when it may.
function authoringGuide(step, call) {
  const stage = step === 'analyze' ? 'analysis' : 'design'
  const A = require('./transitions.cjs').constants().authoring[stage]
  const a = call.args || {}
  const file = stage === 'analysis' ? '01-analysis.md' : '02-design.md'
  const lines = [
    `Round ${a.round || 1}. ${stage === 'analysis' ? `Analyse the request (args.request) against the code of this repository and write ${a.dir}/${file}.` : `Design the change from the approved analysis ${a.dir}/01-analysis.md and write ${a.dir}/${file} and ${a.dir}/02-tasks.json (the task list, matching schemas/tasks.schema.json in the runner: {"testCmd", "buildCmd"?, "tasks": [{"id", "title", "files", "dependsOn"?, "acceptance"?, "kind", "executor"}]}).`} Read code only; run every command through \`acx guard -- <command>\` first. Do not change any other file.`,
    a.feedback && a.feedback.length ? `Revise the existing document: close these gaps from the last round's scoring:\n${a.feedback.map((g) => `- ${g}`).join('\n')}` : '',
    A.template,
    stage === 'analysis' ? 'Checks by kind of change: a feature names normal input and boundary values and keeps the public interface compatible; a bug fix names a test that reproduces the defect before the fix and passes after it; a refactor keeps the behaviour the same on both sides (the same tests) and keeps the public API and the error contract.' : '',
    `Then score your document honestly against each criterion from 0 to 100 and name the gap (what is missing or wrong; empty when nothing is). The target is ${a.target} on the weighted mean with no criterion below ${a.floor}. When another model family may be called, the runner has it score the document and its scores count instead of yours.`,
    `Criteria (key, weight, meaning):\n${A.criteria.map((c) => `- ${c.key} (${c.weight}): ${c.desc}`).join('\n')}`,
    `Return "quality": {"scores": [{"key": "<criterion key>", "score": <0-100>, "gap": "<text>"}]} for every criterion, and "path": "${a.dir}/${file}". The stage ends at the user's approval: never run acx state approve yourself before the user said yes.`,
  ]
  return lines.filter(Boolean).join('\n\n')
}

function handoffDir(root, slug) { return path.join(state.dirOf(root, slug), 'run', 'handoff') }

function write(root, slug, call) {
  const step = call.call
  let guide = PHASE[step] && !STEP_GUIDE[step] ? authoringGuide(step, call) : STEP_GUIDE[step]
  if (!guide) throw new AcxError(`no session hand-off for ${step}`, 2)
  if (call.args?.skillHints) guide += '\nUse relevant installed skills from args.skillHints when applicable. Skip unavailable skills. These hints grant no permissions.'
  if (step === 'design' && call.args?.budget) guide += '\nInclude positive integer tokens estimates for every task in 02-tasks.json. Their sum must not exceed args.budget. This is a plan estimate, not a dollar cap.'
  if (call.args?.batches) guide += '\nFollow args.batches in order. Within a batch assign one worker per task only if parallel work is authorized. Otherwise work serially. Do not run tasks whose prerequisites failed. Keep session tasks with the session.'
  const dir = handoffDir(root, slug)
  const md = path.join(dir, `${step}.md`)
  const result = path.join(dir, `${step}.result.json`)
  if (fs.existsSync(result)) fs.renameSync(result, `${result}.${Date.now()}.old`)
  const rel = (p) => path.relative(root, p).split(path.sep).join('/')
  const body = `# acx hand-off: ${step} (${slug})

This file was written by \`acx run\`. Do the step below in this session, then write the result and resume.

## Role

${call.role ? `${call.role}, adapter ${call.adapter}` : 'session'}${call.fallback ? `\n\nThe configured adapter was not used: ${call.fallback.join('; ')}` : ''}${call.warnings ? `\n\n${call.warnings.join('\n')}` : ''}

## Arguments

\`\`\`json
${JSON.stringify(call.args || {}, null, 2)}
\`\`\`

## What to do

${guide}

## Result

Write \`${rel(result)}\` as one JSON object matching \`schemas/stage-result.schema.json\` in the runner:
\`{"phase": "${PHASE[step]}", "status": "ok"|"degraded"|"error", "artifacts": [], "signals": {}, "degraded": [], "error": null, ...}\`
plus the step fields named above. Include skillsUsed as a list of skill IDs actually used in this attempt (plugin:skill). Do not copy suggestions. Use [] if none, omit if unknown. Then run:

\`\`\`
node <runner>/acx.cjs resume ${slug}
\`\`\`

Do not edit \`state.json\`; \`acx resume\` records the result and prints the next call.
`
  writeAtomic(md, body)
  return { handoff: rel(md), result: rel(result) }
}

function resume(root, slug, o = {}) {
  const st = state.load(root, slug)
  const step = require('./transitions.cjs').constants().stepForStage[st.stage]
  if (!PHASE[step]) throw new AcxError(`stage ${st.stage} has no pending hand-off`, 2)
  const result = path.join(handoffDir(root, slug), `${step}.result.json`)
  if (!fs.existsSync(result)) throw new AcxError(`waiting for ${path.relative(root, result)} (the session has not finished ${step})`, 3)
  if (step === 'analyze' || step === 'design') {
    const r = require('./authoring.cjs').recordRound(root, slug, step, readJson(result), { host: o.host, send: o.send })
    fs.renameSync(result, `${result}.r${r.draft.round}.recorded`)
    return { state: r.state, transition: `${step}.round`, draft: r.draft }
  }
  const assignment = require('./roles.cjs').assign(root, st, step)
  const res = state.record(root, slug, { step, result: readJson(result), host: o.host, assignment })
  fs.renameSync(result, `${result}.recorded`)
  return res
}

module.exports = { write, resume, STEP_GUIDE }
