'use strict'
// External implementer jobs (design 10.3/10.4 `acx job`, agt patch/coord/diff absorbed; moved to M3b in v0.14).
// When roles.implementer is an external adapter that may be called (export rules, design D5), `acx run` makes the
// implement step a job: for each task of 02-tasks.json (kind edit, executor workflow; args.only) in dependsOn order, the
// other model gets the task, the approved analysis and design and the masked contents of the task's files, and proposes
// the new contents of those files. The runner checks the proposal (only the task's files, inside the repository, the file
// unchanged since the request, no file that held a masked secret value or was left out as a secret-looking file), keeps
// the original under `.git/acx/jobs/<jobId>/` and writes the new contents. The approved checkpoint command runs before the
// first task (baseline) and after each wave. `acx job rollback` restores the originals of files nobody changed since.
// Per-file replacements are atomic. Recover an interrupted batch only when the current bytes still match.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { AcxError, gitPath, readJson, writeJsonAtomic, now } = require('./util.cjs')
const external = require('./external.cjs')
const command = require('./command.cjs')

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['files', 'summary'],
  properties: { summary: { type: 'string' }, files: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['path', 'content'], properties: { path: { type: 'string' }, content: { type: 'string' } } } } },
}

function jobsDir(root) { return gitPath(root, 'acx/jobs') }

function safeRel(root, p) {
  const rel = String(p).split('\\').join('/')
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.split('/').some((s) => s === '..' || s === '')) return null
  const exporter = require('./exporter.cjs')
  if (exporter.ambiguousPath(rel) || exporter.internalPath(rel)) return null
  let current = root
  for (const part of rel.split('/')) {
    current = path.join(current, part)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink()) return null
  }
  const abs = path.resolve(root, rel)
  if (!abs.startsWith(path.resolve(root) + path.sep)) return null
  return rel
}

function waves(tasks) {
  const ids = new Set(tasks.map((t) => t.id))
  if (ids.size !== tasks.length) throw new AcxError('Duplicate task id', 2)
  const done = new Set(); const out = []
  let left = tasks.slice()
  while (left.length) {
    const ready = left.filter((t) => (t.dependsOn || []).every((d) => !ids.has(d) || done.has(d)))
    if (!ready.length) throw new AcxError('Cyclic task dependencies', 2)
    const busy = new Set()
    const batch = []
    for (const task of ready) {
      const keys = (task.files || []).map(f => path.posix.normalize(f.replaceAll('\\', '/')).toLowerCase())
      if (keys.some(k => busy.has(k))) continue
      batch.push(task)
      keys.forEach(k => busy.add(k))
      if (batch.length === 4) break
    }
    out.push(batch)
    batch.forEach(t => done.add(t.id))
    left = left.filter(t => !done.has(t.id))
  }
  return out
}

function isWorkflow(t) { return (t.kind || 'edit') === 'edit' && (t.executor || 'workflow') === 'workflow' }

// Each implementation entry carries the outstanding set, not just the last attempt.
function previousFailures(st) {
  for (const h of [...(st.history || [])].reverse()) {
    if (h.type === 'rewind' || (h.type === 'approve' && h.stage === 'design')) break
    if (h.type === 'step' && h.step === 'implement') {
      if (Array.isArray(h.failed)) return h.failed
      return h.transition === 'implement.retry' && Array.isArray(st.next?.args?.only) ? st.next.args.only : []
    }
  }
  return []
}

// Project planning units, not actual provider usage or the dollar ledger.
function estimate(tasks, config = {}, approving = false) {
  const budget = config.budget ?? null
  const missing = tasks.filter(t => t.tokens === undefined)
  // Already approved pre-upgrade plans may lack estimates even with a named budget.
  const required = missing.length !== tasks.length || (approving && budget !== null && budget !== 12000)
  if (required && missing.length) throw new AcxError('Provide estimated tokens for every task before approval: ' + missing.map(t => t.id).join(', '), 2)
  let total = 0
  for (const t of tasks) {
    if (t.tokens === undefined) continue
    if (!Number.isSafeInteger(t.tokens) || t.tokens <= 0 || !Number.isSafeInteger(total + t.tokens)) {
      throw new AcxError('Invalid tokens estimate for ' + t.id, 2)
    }
    total += t.tokens
  }
  if (budget !== null && total > budget) throw new AcxError('Estimated task tokens ' + total + ' exceed saved budget ' + budget, 2)
  return { budget, estimatedTokens: missing.length ? null : total, limit: config.limit ?? null }
}

function retryPlan(tasks, only, st) {
  const selected = plan(tasks, only)
  const picked = new Set(selected.flat())
  const failed = new Set(previousFailures(st).filter(id => !picked.has(id)))
  const blocked = []
  for (const group of waves(tasks)) {
    for (const task of group) {
      if ((task.dependsOn || []).some(id => failed.has(id))) {
        failed.add(task.id)
        if (picked.has(task.id)) blocked.push(task.id)
      }
    }
  }
  const limits = estimate(tasks, st?.config)
  const batches = []
  for (const group of selected) {
    const ready = group.filter(id => !failed.has(id))
    const width = limits.limit ?? ready.length
    if (ready.length && (!Number.isInteger(width) || width < 1)) throw new AcxError('Invalid saved limit', 2)
    for (let i = 0; i < ready.length; i += width) batches.push(ready.slice(i, i + width))
  }
  return { batches, limits,
    blocked, pending: [...new Set([...previousFailures(st).filter(id => !picked.has(id)), ...blocked])] }
}

function plan(tasks, only) {
  const ids = new Set(tasks.map(t => t.id))
  for (const task of tasks) {
    if ((task.dependsOn || []).some(d => !ids.has(d))) throw new AcxError('Unknown dependency for ' + task.id, 2)
  }
  const batches = waves(tasks)
  const selected = Array.isArray(only) && only.length ? new Set(only) : null
  return batches.map(batch => batch.filter(t => isWorkflow(t) && (!selected || selected.has(t.id)))
    .map(t => t.id)).filter(batch => batch.length)
}

function readFileOrNull(p) { try { return fs.readFileSync(p) } catch { return null } }

function replaceChecked(file, bytes, expected, applied) {
  const tmp = file + '.acx-' + crypto.randomUUID()
  const previous = fs.lstatSync(file, { throwIfNoEntry: false })
  if (previous && !previous.isFile()) throw new Error('not a regular file')
  const fd = fs.openSync(tmp, 'wx', previous?.mode ?? 0o666)
  try {
    try { fs.writeFileSync(fd, bytes) } finally { fs.closeSync(fd) }
    if (expected === null) fs.linkSync(tmp, file)
    else {
      if (!previous || sha(fs.readFileSync(file)) !== expected) throw new Error('file changed before replacement')
      fs.renameSync(tmp, file)
    }
    applied?.()
  } finally { fs.rmSync(tmp, { force: true }) }
}

// -> a stage result (phase implementation) for `acx state record`, plus jobs
function run(root, slug, st, call, adapter, o = {}) {
  const dir = path.join(root, st.dir)
  const all = readJson(path.join(dir, '02-tasks.json')).tasks || []
  const only = call.args && Array.isArray(call.args.only) && call.args.only.length ? new Set(call.args.only) : null
  const picked = all.filter((t) => !only || only.has(t.id))
  const mine = picked.filter(isWorkflow)
  const sessionTasks = picked.filter((t) => !mine.includes(t)).map((t) => t.id)
  const base = { phase: 'implementation', artifacts: [], signals: {}, degraded: [], error: null, adapter, jobs: [] }
  if (!mine.length) return Object.assign(base, sessionTasks.length ? { status: 'ok', stopReason: 'session-only', sessionTasks, buildOk: true, failed: [] } : { status: 'error', stopReason: 'no-tasks', note: 'no task selected', buildOk: false, failed: [] })
  const design = st.approvals.find((a) => a.stage === 'design') || {}
  const cmds = design.commands || {}
  const checkpoint = (call.args && call.args.checkpointCmd) || cmds.testCmd
  const retry = retryPlan(all, call.args?.only, st)
  const result = Object.assign(base, { status: 'ok', failed: [...retry.pending], skipped: [...retry.blocked], sessionTasks, notes: [], recovered: [] })
  for (const id of retry.blocked) result.notes.push(id + ': prerequisite failed in previous attempt')
  let baselineOk = true
  if (checkpoint) {
    const b = command.run(root, checkpoint)
    if (b.refused) return Object.assign(result, { status: 'error', stopReason: 'bad-args', note: `checkpoint command refused: ${b.reason}`, buildOk: false })
    baselineOk = b.ok
    result.baseline = { ok: b.ok, failures: b.ok ? [] : [b.output.slice(-500)], failedCount: b.ok ? 0 : 1 }
  }
  const docs = ['01-analysis.md', '02-design.md'].filter((f) => fs.existsSync(path.join(dir, f))).map((f) => ({ name: `${f} (approved)`, text: fs.readFileSync(path.join(dir, f), 'utf8') }))
  const byId = new Map(mine.map(t => [t.id, t]))
  const remaining = new Set(retry.batches.flat())
  for (const wave of retry.batches) {
    const checkpointJobs = []
    for (const id of wave) {
      remaining.delete(id)
      const task = byId.get(id)
      if ((task.dependsOn || []).some(d => result.failed.includes(d))) {
        result.failed.push(id)
        result.skipped.push(id)
        result.notes.push(id + ': prerequisite failed')
        continue
      }
      const rels = (task.files || []).map((f) => safeRel(root, f))
      if (!rels.length || rels.some((r) => !r)) { result.failed.push(task.id); result.notes.push(`${task.id}: no target files, or a path outside the repository`); continue }
      const before = new Map(rels.map((r) => [r, readFileOrNull(path.join(root, r))]))
      const items = docs.concat([{ name: 'task', text: JSON.stringify(task, null, 2) }], rels.map((r) => ({ name: r, path: r, text: before.get(r) === null ? '[new file]' : before.get(r).toString('utf8') })))
      const instructions = 'Implement one task. Return complete contents only for changed paths listed in task.files. Preserve unrelated behavior and tests. Answer with JSON matching the schema: summary and files [{path, content}].'
      const r = external.send(root, st, { slug, step: 'implement', purpose: `job ${task.id}`, adapter, items, instructions, schema: SCHEMA, exec: o.exec })
      if (!r.ok) { result.failed.push(task.id); result.notes.push(`${task.id}: ${r.reason}`); continue }
      const problems = []
      const files = Array.isArray(r.content.files) ? r.content.files : []
      if (new Set(files.map(f => String(f.path).replaceAll('\\', '/').toLowerCase())).size !== files.length) problems.push('duplicate proposal path')
      for (const f of files) {
        const rel = safeRel(root, f.path)
        if (!rel || !rels.includes(rel)) problems.push(`proposal names a file outside the task: ${f.path}`)
        else if (r.maskedNames.includes(rel) || r.excluded.includes(rel)) problems.push(`${rel} holds secret values the model saw masked: change it in the session`)
        else { const cur = readFileOrNull(path.join(root, rel)); if ((cur === null) !== (before.get(rel) === null) || (cur && !cur.equals(before.get(rel)))) problems.push(`${rel} changed while the proposal was made`) }
        if (typeof f.content !== 'string') problems.push(`${f.path}: content is not text`)
      }
      if (!files.length) problems.push('empty proposal')
      if (problems.length) { result.failed.push(task.id); result.notes.push(`${task.id}: ${problems.join('; ')}`); continue }
      const jobId = `${now().replace(/[-:.TZ]/g, '').slice(0, 14)}-${task.id}-${r.callId.slice(0, 8)}`
      const jd = path.join(jobsDir(root), jobId)
      const manifest = { jobId, slug, task: task.id, adapter, callId: r.callId, at: now(), summary: String(r.content.summary || '').slice(0, 2000), files: [] }
      let pending = false
      try {
        for (const f of files) {
          const rel = safeRel(root, f.path)
          const old = before.get(rel)
          if (old !== null) { fs.mkdirSync(path.dirname(path.join(jd, 'before', rel)), { recursive: true }); fs.writeFileSync(path.join(jd, 'before', rel), old) }
          const buf = Buffer.from(f.content, 'utf8')
          fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
          manifest.files.push({ path: rel, before: old === null ? null : sha(old), after: sha(buf) })
          pending = true
          writeJsonAtomic(path.join(jd, 'manifest.json'), manifest)
          replaceChecked(path.join(root, rel), buf, manifest.files.at(-1).before, () => { pending = false })
        }
      } catch (e) {
        result.failed.push(id)
        result.applyInterrupted = true
        result.notes.push(id + ': apply failed: ' + e.message)
        // Keep the write-ahead record only for files actually published by this job.
        if (pending) {
          manifest.files.pop()
          try { writeJsonAtomic(path.join(jd, 'manifest.json'), manifest) }
          catch (err) {
            result.recoveryConflict = true
            result.notes.push(id + ': manifest repair failed: ' + err.message)
          }
        }
        if (manifest.files.length) {
          result.jobs.push(jobId)
          recover(root, [manifest], result)
        }
        break
      }
      result.jobs.push(jobId)
      checkpointJobs.push(manifest)
    }
    if (result.applyInterrupted) break
    if (checkpoint) {
      const c = command.run(root, checkpoint)
      if (!c.ok && baselineOk) {
        result.stopReason = 'checkpoint-failed'
        result.signals.checkpointsOk = false
        result.notes.push(`checkpoint failed after wave: ${c.output.slice(-300)}`)
        recover(root, checkpointJobs, result)
        break
      }
    }
  }
  result.skipped.push(...remaining)
  result.failed = [...new Set([...result.failed, ...remaining])]
  if (result.recoveryConflict) {
    result.status = 'error'
    result.buildOk = false
    result.buildErrors = 'Recovery conflict: inspect job backups and rewind before retrying'
    return result
  }
  result.buildOk = true
  if (cmds.buildCmd) { const b = command.run(root, cmds.buildCmd); result.buildOk = b.ok; if (!b.ok) result.buildErrors = b.refused ? b.reason : b.output.slice(-500) }
  if (result.failed.length || result.stopReason) result.status = 'degraded'
  return result
}

function list(root, slug, strict = false) {
  const d = jobsDir(root)
  if (!fs.existsSync(d)) return []
  return fs.readdirSync(d).sort().map(id => {
    try {
      const manifest = readJson(path.join(d, id, 'manifest.json'))
      if (strict && (!manifest?.slug || manifest.jobId !== id || !Array.isArray(manifest.files))) throw new Error('invalid job')
      return manifest
    } catch {
      if (strict) throw new AcxError('incomplete job manifest', 2)
      return null
    }
  }).filter(m => m && (!slug || m.slug === slug))
}

// Restore the originals of a job's files (newest job first with --all). A file changed since the job is left alone.
function rollback(root, slug, jobId) {
  const jobs = list(root, slug).filter((m) => !jobId || m.jobId === jobId).reverse()
  if (jobId && !jobs.length) throw new AcxError(`no job ${jobId} for ${slug}`, 2)
  return restore(root, jobs)
}

function recover(root, jobs, result) {
  for (const m of [...jobs].reverse()) {
    result.failed.push(m.task)
    try {
      const r = restore(root, [m])
      if (r.conflicts.length) throw new Error(r.conflicts.join('; '))
      result.recovered.push(m.task)
    } catch (e) {
      result.recoveryConflict = true
      result.notes.push(m.task + ': recovery stopped: ' + e.message)
    }
  }
}

function restore(root, jobs) {
  const restored = []; const conflicts = []
  for (const m of jobs) {
    if (m.rolledBack) continue
    const priorConflicts = conflicts.length
    const mine = []
    for (const f of m.files) {
      const target = path.join(root, f.path)
      const stat = fs.lstatSync(target, { throwIfNoEntry: false })
      if (!stat && f.before === null) continue
      if (!stat?.isFile()) { conflicts.push(m.jobId + ': missing or non-regular target'); continue }
      const cur = readFileOrNull(target)
      if (cur && sha(cur) === f.before) continue
      if (!cur || sha(cur) !== f.after) { conflicts.push(`${m.jobId}: ${f.path} changed since the job`); continue }
      if (f.before !== null) {
        const backup = readFileOrNull(path.join(jobsDir(root), m.jobId, 'before', f.path))
        if (!backup || sha(backup) !== f.before) { conflicts.push(m.jobId + ': invalid backup for ' + f.path); continue }
      }
      mine.push(f)
    }
    if (conflicts.length !== priorConflicts) continue
    for (const f of mine) {
      if (f.before === null) fs.rmSync(path.join(root, f.path))
      else {
        const bytes = fs.readFileSync(path.join(jobsDir(root), m.jobId, 'before', f.path))
        if (sha(bytes) !== f.before) throw new Error('backup changed during recovery')
        replaceChecked(path.join(root, f.path), bytes, f.after)
      }
      restored.push(f.path)
    }
    m.rolledBack = now()
    writeJsonAtomic(path.join(jobsDir(root), m.jobId, 'manifest.json'), m)
  }
  return { restored, conflicts }
}

module.exports = { run, list, rollback, waves, plan, estimate, retryPlan, safeRel, SCHEMA }
