#!/usr/bin/env node
// acx runner (design D3: shipped in the sdlc plugin; entry `node <sdlc>/runner/acx.cjs`). Node 24, no dependencies.
// Exit codes (constants.json exitCodes): 0 ok, 1 error, 2 refused or invalid input, 3 waiting on the session or the user.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { AcxError, repoRoot, readJson } = require('./lib/util.cjs')

const USAGE = `usage: acx <command> [options]   (global: --repo <path>, --json)
  impact <slug>                         changed JS/TS/Python/Java/JSP/MyBatis symbols, candidate callers and tests
  detection <slug> [--limit 10]         run changed Node tests against isolated return-value mutations
  skill-stats <slug>                    reported skill use, repeat attempts and successful steps
  benchmark record --input FILE --model NAME --version VERSION --score 0..100 [--host claude|codex|cli] [--profile NAME] [--rubric ID] [--cost USD]
  benchmark compare --input FILE [--model NAME] [--version VERSION] [--host HOST] [--profile NAME] [--rubric ID]
  memory put KEY --text NOTE [--days 30] | memory get KEY | memory list | memory delete KEY | memory purge
  doctor [--record] [--strict]           check tools, project and export settings; --strict exits 2 on missed checks
  dashboard [--watch] [--interval 2]      local progress, failures and costs; --json --watch streams JSON lines
  request <text> [--slug NAME] [--profile NAME]  initialize and show the next step without granting approval
  state init <slug> --request <text> [--profile NAME] [--quality-analysis <level>] [--quality-design <level>] [--host claude|codex|cli]
  state preview <slug> --stage analysis|design
  state approve <slug> --stage analysis|design [--review-token HASH --operation-id ID] [--score N] [--target N] [--rounds N] [--scoring panel|cross|single]
  state record <slug> --step implement|test|review|report --result <file|->
  state advance <slug> --to <stage> [--reason <text>]
  state rewind <slug> --to analysis|design --reason <text>
  state recovery <slug>                  inspect interrupted work without unlocking it
  state verify <slug>                    approved files and commands unchanged?
  state show <slug>
  next <slug>                            the next call for this run, from state.json
  run <slug>                             hand the next step to the session: writes run/handoff/<step>.md, exit 3 (analyze and
                                         design too: draft, score, then the user gate)
  resume <slug>                          record run/handoff/<step>.result.json and print the next call (exit 3 while waiting)
  validate <slug>                        check .sdlc/<slug> artifacts against schemas/sdlc
  trace <slug>                           run the test gate now (design 4.3): counts, AC links, fail -> pass; writes trace.json
  job list <slug> | job rollback <slug> [<jobId>|--all]
                                         external implementer jobs: list them, or restore the files they wrote
  calls <slug>                           external calls of the run: cost, dollars left, ledger chain, cross review votes checked
  config init|check                      create or check acx.config.json (agt fields + crossReview + roles)
  config consent --show|--grant|--revoke export consent for this repository, kept in .git/acx/consent.json (grant: terminal only)
  demo --dir <path>                      create the example repository (a small Node project, its request and the run steps)
  guard [--shell bash|pwsh] -- <command> runguard deny/ask policy for a runner command (exit 0 allow, 2 deny, 3 ask)
  exclude                                register .sdlc/ and .acx/ in the repository's info/exclude
`

function parse(argv) {
  const pos = []; const opt = {}; let rest = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') { rest = argv.slice(i + 1); break }
    if (a.startsWith('--')) {
      const k = a.slice(2)
      if (['json', 'record', 'grant', 'revoke', 'show', 'all', 'strict', 'watch'].includes(k)) opt[k] = true
      else { if (i + 1 >= argv.length) throw new AcxError(`--${k} needs a value`, 2); opt[k] = argv[++i] }
    } else pos.push(a)
  }
  return { pos, opt, rest }
}

function out(opt, obj, text) {
  if (opt.json || text === undefined) process.stdout.write(JSON.stringify(obj, null, 2) + '\n')
  else process.stdout.write(text.endsWith('\n') ? text : text + '\n')
}

function quality(v) { return v ? { level: v } : undefined }

function readResult(arg) {
  if (!arg) throw new AcxError('--result is required (a file, or - for stdin)', 2)
  const text = arg === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(path.resolve(arg), 'utf8')
  try { return JSON.parse(text) } catch (e) { throw new AcxError(`--result is not JSON: ${e.message}`, 2) }
}

// The next call with its role and adapter (design D5) when the repository root is known.
function nextCall(st, root) {
  const n = nextCallBare(st)
  if (root && n.call && !['end', 'session', 'approve'].includes(n.call)) {
    const roles = require('./lib/roles.cjs')
    const a = roles.assign(root, st, n.call)
    if (a) {
      n.role = a.role
      let targets = []
      if (n.call === 'design') n.args = { ...n.args, budget: st.config?.budget ?? null, limit: st.config?.limit ?? null }
      if (n.call === 'implement') {
        const tasks = readJson(path.join(root, st.dir, '02-tasks.json')).tasks
        try {
          const retry = require('./lib/job.cjs').retryPlan(tasks, n.args?.only, st)
          n.args = { ...n.args, batches: retry.batches, limits: retry.limits, blockedTasks: retry.blocked }
          const ids = new Set(n.args.batches.flat())
          targets = tasks.filter(t => ids.has(t.id))
        } catch (error) {
          if (!(error instanceof AcxError)) throw error
          throw new AcxError(`${error.message}. Revisit the approved plan with acx state rewind ${path.basename(st.dir)} --to design --reason "invalid task graph" and obtain design approval again.`, 2)
        }
      }
      const skillHints = require('./lib/routing.cjs').route(root, st.request, n.call, targets)
      if (skillHints.length) n.args = { ...n.args, skillHints }
      n.adapter = a.adapter
      if (a.fallback) n.fallback = a.fallback
      if (a.sandboxed) n.sandboxed = a.sandboxed
      if (a.review) { n.review = a.review; n.args = Object.assign({}, n.args, { reviewMode: a.review.mode }) }
      const note = roles.reviewNote(a)
      if (note) n.warnings = [note]
    }
  }
  return n
}

function nextCallBare(st) {
  const C = require('./lib/transitions.cjs').constants()
  const dir = st.dir
  if (st.stage === 'done') return { call: 'end', stage: 'done', note: 'this run is finished' }
  if (st.stage === 'analysis' || st.stage === 'design') {
    // the Codex path drafts and scores round by round (lib/authoring.cjs); the Claude Workflow loops inside one call
    const a = require('./lib/authoring.cjs')
    if (!a.drafts(st, st.stage).length) return { call: C.stepForStage[st.stage], stage: st.stage, gate: 'user', args: { dir, quality: st.quality[st.stage], request: st.request, round: 1 }, note: 'user gate: show the result, then acx state approve' }
    return a.next(st, st.stage)
  }
  const design = st.approvals.find((a) => a.stage === 'design')
  const testCmd = design && design.commands ? design.commands.testCmd : undefined
  if (st.next && st.next.stage === st.stage && st.next.call !== 'end') {
    const n = JSON.parse(JSON.stringify(st.next))
    n.args = Object.assign({ dir }, n.args || {})
    if (n.call === 'implement' && testCmd) n.args.checkpointCmd = testCmd
    if ((n.call === 'test' || n.call === 'review') && testCmd) n.args.testCmd = testCmd
    if (n.call === 'review' || n.call === 'report') n.args.baseRef = st.baseRef
    if (n.call === 'implement' && st.loop.baseline) n.args.baseline = st.loop.baseline
    return n
  }
  const step = C.stepForStage[st.stage]
  const args = { dir }
  if (step === 'implement' && testCmd) args.checkpointCmd = testCmd
  if (step === 'test') { args.mode = st.loop.needFull ? 'full' : 'verify'; if (testCmd) args.testCmd = testCmd }
  if (step === 'review') { args.baseRef = st.baseRef; if (testCmd) args.testCmd = testCmd }
  if (step === 'report') { args.baseRef = st.baseRef; args.history = st.history }
  return { call: step, stage: st.stage, args }
}

function validateRun(root, slug) {
  const schema = require('./lib/schema.cjs')
  const state = require('./lib/state.cjs')
  const dir = state.dirOf(root, slug)
  const checks = [['state.json', 'state.schema.json'], ['02-tasks.json', 'tasks.schema.json'], ['trace.json', 'trace.schema.json'], [path.join('run', 'test-plan.json'), 'test-plan.schema.json']]
  const results = []
  for (const [f, s] of checks) {
    const p = path.join(dir, f)
    if (!fs.existsSync(p)) { results.push({ file: f, present: false }); continue }
    let errors
    try { errors = schema.validate(schema.load(s), JSON.parse(fs.readFileSync(p, 'utf8'))) } catch (e) { errors = [e.message] }
    results.push({ file: f.split(path.sep).join('/'), present: true, ok: !errors.length, errors: errors.slice(0, 20) })
  }
  return { ok: results.every((r) => !r.present || r.ok), results }
}

function main(argv) {
  const [cmd, ...more] = argv
  if (!cmd || cmd === 'help' || cmd === '--help') { process.stdout.write(USAGE); return 0 }
  const { pos, opt, rest } = parse(more)
  const cwd = opt.repo ? path.resolve(opt.repo) : process.cwd()
  if (cmd === 'dashboard') {
    const dashboard = require('./lib/dashboard.cjs')
    const root = repoRoot(cwd)
    const interval = Number(opt.interval ?? 2)
    if (!Number.isInteger(interval) || interval < 1 || interval > 3600) throw new AcxError('interval must be 1..3600 seconds', 2)
    const draw = () => {
      const data = dashboard.snapshot(root)
      const clear = opt.watch && process.stdout.isTTY ? '\x1b[2J\x1b[H' : ''
      process.stdout.write(opt.json ? JSON.stringify(data) + '\n' : clear + dashboard.render(data, { width: process.stdout.columns }))
    }
    draw()
    if (opt.watch) {
      const timer = setInterval(() => {
        try { draw() } catch (err) { clearInterval(timer); process.stderr.write('dashboard unavailable\n'); process.exitCode = 1 }
      }, interval * 1000)
    }
    return 0
  }
  if (cmd === 'request') {
    const request = (rest || pos).join(' ').trim()
    if (!request || (rest && pos.length)) throw new AcxError('usage: acx request [--slug NAME] [--profile NAME] -- <text>', 2)
    const root = repoRoot(cwd)
    const slug = opt.slug ?? ('request-' + require('node:crypto').createHash('sha256').update(request).digest('hex').slice(0, 16))
    const result = require('./lib/state.cjs').init(root, slug, { request, profile: opt.profile, host: opt.host,
      qualityAnalysis: quality(opt['quality-analysis']), qualityDesign: quality(opt['quality-design']) })
    const next = nextCall(result.state, root)
    out(opt, { slug, stage: result.state.stage, resumed: result.resumed, warnings: result.warnings, next })
    return next.gate === 'user' ? 3 : 0
  }
  if (['impact', 'detection', 'skill-stats'].includes(cmd)) {
    const root = repoRoot(cwd)
    const st = require('./lib/state.cjs').load(root, pos[0])
    if (cmd === 'impact') out(opt, require('./lib/impact.cjs').impact(root, st.baseRef))
    if (cmd === 'detection') {
      const report = require('./lib/detection.cjs').measure(root, st.baseRef, Number(opt.limit ?? 10))
      out(opt, report)
      return report.status === 'control-failed' ? 2 : 0
    }
    if (cmd === 'skill-stats') out(opt, require('./lib/usage.cjs').summarize(st.history))
    return 0
  }
  if (cmd === 'memory' || cmd === 'benchmark') {
    out(opt, require('./lib/records.cjs')[cmd](repoRoot(cwd), pos, opt))
    return 0
  }

  if (cmd === 'doctor') {
    const d = require('./lib/doctor.cjs')
    const res = d.run({ record: !!opt.record, cwd })
    out(opt, res, d.print(res))
    return opt.strict && Object.values(res.checks).some(c => !c.ok) ? 2 : 0
  }

  if (cmd === 'guard') {
    if (!rest || !rest.length) throw new AcxError('usage: acx guard [--shell bash|pwsh] -- <command>', 2)
    const root = repoRoot(cwd)
    const r = require('./lib/guard.cjs').check(root, rest.join(' '), { shell: opt.shell })
    out(opt, r, `${r.decision}${r.reason ? `: ${r.reason}` : ''}`)
    return r.decision === 'allow' ? 0 : r.decision === 'ask' ? 3 : 2
  }

  if (cmd === 'exclude') {
    const warnings = require('./lib/state.cjs').ensureExclude(repoRoot(cwd))
    out(opt, { ok: true, warnings }, ['excluded .sdlc/ and .acx/'].concat(warnings.map((w) => `WARN ${w}`)).join('\n'))
    return 0
  }

  if (cmd === 'state') {
    const state = require('./lib/state.cjs')
    const [sub, slug] = pos
    const root = repoRoot(cwd)
    if (!slug) throw new AcxError(`usage: acx state ${sub || '<sub>'} <slug> ...`, 2)
    let res
    switch (sub) {
      case 'init': res = state.init(root, slug, { request: opt.request, profile: opt.profile, qualityAnalysis: quality(opt['quality-analysis']), qualityDesign: quality(opt['quality-design']), host: opt.host }); break
      case 'preview': res = state.preview(root, slug, { stage: opt.stage }); break
      case 'approve': res = state.approve(root, slug, { stage: opt.stage, score: opt.score, target: opt.target, rounds: opt.rounds, scoring: opt.scoring, reviewToken: opt['review-token'], operationId: opt['operation-id'] }); break
      case 'record': {
        res = require('./lib/execution.cjs').guarded(root, slug, 'record', (cur, warnings) => {
          const assignment = require('./lib/roles.cjs').assign(root, cur, opt.step)
          const recorded = state.record(root, slug, { step: opt.step, result: readResult(opt.result), host: opt.host, assignment, maxCycles: opt['max-cycles'] === undefined ? undefined : Number(opt['max-cycles']) })
          return { ...recorded, warnings }
        })
        break
      }
      case 'advance': res = state.advance(root, slug, { to: opt.to, reason: opt.reason }); break
      case 'rewind': res = state.rewind(root, slug, { to: opt.to, reason: opt.reason }); break
      case 'recovery': out(opt, require('./lib/execution.cjs').recoveryStatus(root, slug)); return 0
      case 'verify': res = state.verify(root, slug); out(opt, { ok: res.ok, problems: res.problems, warnings: res.warnings }); return res.ok ? 0 : 2
      case 'show': res = { state: state.load(root, slug) }; break
      default: throw new AcxError(`unknown state subcommand ${sub}\n${USAGE}`, 2)
    }
    out(opt, Object.assign({ ok: true }, res))
    return 0
  }

  if (cmd === 'next') {
    const [slug] = pos
    if (!slug) throw new AcxError('usage: acx next <slug>', 2)
    const root = repoRoot(cwd)
    const st = require('./lib/state.cjs').load(root, slug)
    const n = nextCall(st, root)
    if (st.config && !st.config.profile && st.config.configBlob !== undefined) {
      const check = require('./lib/config.cjs').checkRun(root, st.config)
      const notes = [...check.warnings, ...check.problems]
      if (notes.length) n.warnings = [...(n.warnings || []), ...notes]
    }
    out(opt, n)
    return n.call === 'session' ? 3 : 0
  }

  if (cmd === 'run' || cmd === 'resume') {
    const [slug] = pos
    if (!slug) throw new AcxError(`usage: acx ${cmd} <slug>`, 2)
    const root = repoRoot(cwd)
    const state = require('./lib/state.cjs')
    const handoff = require('./lib/handoff.cjs')
    const warnings = state.ensureExclude(root)
    return require('./lib/execution.cjs').guarded(root, slug, cmd, (st, notices) => {
      warnings.push(...notices)
      if (cmd === 'resume') {
        const r = handoff.resume(root, slug, { host: opt.host })
        const n = nextCall(r.state, root)
        out(opt, { ok: true, transition: r.transition, gate: r.gate || undefined, cross: r.cross || undefined, draft: r.draft || undefined, next: n, warnings })
        return n.call === 'approve' ? 3 : 0
      }
      const n = nextCall(st, root)
      if (n.call === 'approve') { out(opt, { ok: true, waiting: 'user', next: n, warnings }); return 3 }
      if (n.call === 'end') { out(opt, { ok: true, done: true, next: n, warnings }); return 0 }
      if (n.call === 'session') throw new AcxError('the session tasks of 02-tasks.json are pending: do them, then acx state advance <slug> --to test', 3)
      if (n.call === 'implement' && n.adapter && n.adapter !== 'session') {
        // an external implementer that may be called (design D5): the runner runs the step as jobs and records it
        if (n.sandboxed) throw new AcxError(`the implement step calls ${n.adapter} (another model): ${n.sandboxed}. Nothing was run. Run acx run ${slug} again outside the sandbox (ask the user to approve it once); do not change the sandbox settings`, 2)
        const result = require('./lib/job.cjs').run(root, slug, st, n, n.adapter)
        const rec = state.record(root, slug, { step: 'implement', result, host: opt.host, assignment: { role: n.role, adapter: n.adapter } })
        const nn = nextCall(rec.state, root)
        out(opt, { ok: !result.recoveryConflict, transition: rec.transition, jobs: result.jobs, failed: result.failed, skipped: result.skipped, recovered: result.recovered, recoveryConflict: !!result.recoveryConflict, notes: result.notes, next: nn, warnings })
        if (result.recoveryConflict) return 2
        return 0
      }
      const h = handoff.write(root, slug, n)
      out(opt, Object.assign({ ok: true, waiting: 'session', next: n, warnings }, h))
      return 3
    })
  }

  if (cmd === 'validate') {
    const [slug] = pos
    if (!slug) throw new AcxError('usage: acx validate <slug>', 2)
    const r = validateRun(repoRoot(cwd), slug)
    out(opt, r)
    return r.ok ? 0 : 2
  }

  if (cmd === 'trace') {
    const [slug] = pos
    if (!slug) throw new AcxError('usage: acx trace <slug>', 2)
    const root = repoRoot(cwd)
    const state = require('./lib/state.cjs')
    state.ensureExclude(root)
    const gate = require('./lib/collect.cjs').testGate(root, slug, state.load(root, slug), {})
    out(opt, gate, [`test gate: ${gate.status}`].concat(gate.problems.map((p) => `  ${p}`), (gate.warnings || []).map((w) => `  WARN ${w}`)).join('\n'))
    return gate.status === 'pass' ? 0 : 2
  }

  if (cmd === 'job') {
    const [sub, slug, jobId] = pos
    if (!slug || !['list', 'rollback'].includes(sub)) throw new AcxError('usage: acx job list <slug> | acx job rollback <slug> [<jobId>|--all]', 2)
    const job = require('./lib/job.cjs')
    const root = repoRoot(cwd)
    if (sub === 'list') { const l = job.list(root, slug); out(opt, { jobs: l }, l.map((m) => `${m.jobId} ${m.task} ${m.adapter} ${m.files.length} file(s)${m.rolledBack ? ' (rolled back)' : ''}`).join('\n') || 'no jobs'); return 0 }
    if (!jobId && !opt.all) throw new AcxError('acx job rollback needs a job id or --all', 2)
    const r = job.rollback(root, slug, jobId)
    if (r.restored.length) r.warning = 'Run state unchanged. Recheck approvals and rewind to design before reimplementation.'
    out(opt, r, [`restored ${r.restored.length} file(s)`, ...(r.warning ? [r.warning] : [])].concat(r.conflicts.map((c) => `  kept: ${c}`)).join('\n'))
    return r.conflicts.length ? 2 : 0
  }

  if (cmd === 'calls') {
    const [slug] = pos
    if (!slug) throw new AcxError('usage: acx calls <slug>', 2)
    const root = repoRoot(cwd)
    const st = require('./lib/state.cjs').load(root, slug)
    const ledger = require('./lib/ledger.cjs')
    const all = ledger.rows(root)
    const list = [...ledger.calls(all, slug).values()].map((c) => {
      const r = c.reserve || {}; const d = c.done || {}
      return { callId: r.callId || d.callId, step: r.step, purpose: r.purpose, adapter: r.adapter, model: d.model || r.model, ok: c.done ? d.ok : null, failure: d.failure || null, usd: d.usd === undefined ? null : d.usd, usdSource: d.usdSource || (Number.isFinite(d.usd) ? 'reported' : null), limit: r.limit, masked: r.masked, excluded: (r.excluded || []).length, requestId: d.requestId || null }
    })
    const chain = ledger.verify(root, slug)
    const votes = require('./lib/cross.cjs').verifyVotes(root, slug, st)
    const known = list.reduce((n, c) => n + (Number.isFinite(c.usd) ? c.usd : 0), 0)
    const estimated = list.filter((c) => c.usdSource === 'estimated').length
    const res = { calls: list, spentUSD: Math.round(known * 1e6) / 1e6, estimatedCalls: estimated, unknownCost: list.filter((c) => c.ok !== null && !Number.isFinite(c.usd)).length, leftUSD: ledger.balance(all, slug, st.config.policy), policy: st.config.policy, ledger: chain, votes }
    const text = [`${list.length} external call(s), $${res.spentUSD} known cost${estimated ? ` (${estimated} estimated from tokens)` : ''}${res.unknownCost ? ` (+${res.unknownCost} without a reported cost, charged at the limit)` : ''}, $${res.leftUSD} left`, `ledger: ${chain.ok ? 'intact' : 'BROKEN'}`].concat(chain.problems.map((p) => `  ${p}`), list.map((c) => `  ${c.callId} ${c.step}/${c.purpose} ${c.adapter} ${c.ok === null ? 'unfinished' : c.ok ? 'ok' : `failed ${c.failure}`} usd=${c.usd}${c.usdSource === 'estimated' ? ' (estimated)' : ''} masked=${c.masked}`), votes.map((v) => `  vote ${v.callId}: ${v.status}${v.reason ? ` (${v.reason})` : ''}`)).join('\n')
    res.usage = ledger.usage(all, slug)
    const usageLines = res.usage.map(g => `  ${g.adapter}/${g.step}: ${g.inputTokens} in, ${g.outputTokens} out, ${g.unknownTokens} unmetered, $${g.knownUSD} known`)
    out(opt, res, [text, ...usageLines].join('\n'))
    return chain.ok && votes.every((v) => v.status === 'cross') ? 0 : 2
  }

  if (cmd === 'config') {
    const config = require('./lib/config.cjs')
    const root = repoRoot(cwd)
    const [sub] = pos
    if (sub === 'init') { const r = config.init(root); out(opt, r, `${r.created ? 'created' : 'exists'} ${r.file}${r.check.problems.length ? '\n' + r.check.problems.map((p) => `  ERROR ${p}`).join('\n') : ''}`); return r.check.problems.length ? 2 : 0 }
    if (sub === 'check') {
      const r = config.load(root, opt.profile)
      const warnings = []
      if (!r.present) warnings.push('no acx.config.json (defaults apply: cross review on, no export, no dollar limit)')
      const pol = r.settings.policy || {}
      if (!pol.totalUSD || !pol.perCallUSD) warnings.push('no dollar limit (policy.totalUSD, policy.perCallUSD): external calls stay off')
      if (!r.settings.crossReview.allowExternal) warnings.push('crossReview.allowExternal is false: external calls stay off')
      if (!config.consentValid(root)) warnings.push('no export consent for this repository (acx config consent --grant, in a terminal)')
      out(opt, { ok: !r.problems.length, problems: r.problems, warnings, profile: r.profile, settings: r.settings }, [r.problems.length ? 'invalid' : 'valid'].concat(r.problems.map((p) => `  ERROR ${p}`), warnings.map((w) => `  WARN ${w}`)).join('\n'))
      return r.problems.length ? 2 : 0
    }
    if (sub === 'consent') {
      if (opt.revoke) { out(opt, config.revokeConsent(root), 'export consent revoked'); return 0 }
      if (opt.grant) {
        const interactive = !!(process.stdin.isTTY && process.stdout.isTTY)
        if (interactive) {
          const name = path.basename(root)
          process.stdout.write(`Send this repository's content (diffs, specs) to model services other than the current host?\nThis only takes effect with crossReview.allowExternal true and dollar limits in acx.config.json.\nType the folder name (${name}) to confirm: `)
          if (readLine().trim() !== name) { process.stdout.write('not confirmed; nothing changed\n'); return 2 }
        }
        const c = config.grantConsent(root, { interactive })
        out(opt, c, `export consent granted for ${c.root}`)
        return 0
      }
      const c = config.readConsent(root)
      out(opt, { consent: c, valid: config.consentValid(root) }, c ? `consent: ${config.consentValid(root) ? 'valid' : 'not valid for this repository'} (${c.at})` : 'no export consent')
      return 0
    }
    throw new AcxError('usage: acx config init|check|consent --show|--grant|--revoke', 2)
  }

  if (cmd === 'demo') {
    if (!opt.dir) throw new AcxError('usage: acx demo --dir <new folder>', 2)
    const r = require('./lib/demo.cjs').create(path.resolve(opt.dir))
    out(opt, r, r.text)
    return 0
  }

  throw new AcxError(`unknown command ${cmd}\n${USAGE}`, 2)
}

// One line from the terminal (consent confirmation): synchronous, so the CLI stays a plain function.
function readLine() {
  const buf = Buffer.alloc(1)
  let s = ''
  for (;;) {
    let n = 0
    try { n = fs.readSync(0, buf, 0, 1, null) } catch (e) { if (e.code === 'EAGAIN') continue; break }
    if (!n) break
    const ch = buf.toString('utf8')
    if (ch === '\n') break
    if (ch !== '\r') s += ch
  }
  return s
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)) } catch (e) {
    process.stderr.write(`acx: ${e.message}\n`)
    process.exitCode = e instanceof AcxError ? e.code : 1
  }
}

module.exports = { main, nextCall, validateRun, readJson }
