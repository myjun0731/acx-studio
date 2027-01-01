// Parallel agent orchestration: DAG validation, bounded concurrency, cancellation and failure propagation.
// Host-agnostic: real Codex/Claude workers and UI are injected by the caller.

export type Host = 'codex' | 'claude'

export interface OrchestrateTask {
  id: string
  role: string
  host: Host
  prompt: string
  dependsOn: string[]
  exclusive?: string[]
  needsInput?: boolean
}

export type Worker = (
  task: Readonly<OrchestrateTask>,
  dependencyResults: Readonly<Record<string, string>>,
  signal: AbortSignal,
) => Promise<string>

export type TaskStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled'

export interface TaskOutcome {
  id: string
  role: string
  host: Host
  status: TaskStatus
  output?: string
  error?: string
  /** For skipped tasks: id of the failed task that blocked this one. */
  blockedBy?: string
  dependencies?: ReadonlyArray<{id:string,host:Host}>
  startedAt?: number
  endedAt?: number
}

export interface OrchestrateResult {
  status: 'succeeded' | 'failed' | 'cancelled'
  /** Ids of tasks in the order they finished (succeeded or failed). */
  order: string[]
  tasks: Record<string, TaskOutcome>
}

export type OrchestrateEvent =
  | {type: 'start', id: string}
  | {type: 'succeeded', id: string, output: string}
  | {type: 'failed', id: string, error: string}
  | {type: 'skipped', id: string, blockedBy: string}
  | {type: 'cancelled', id: string}

export interface OrchestrateOptions {
  /** Maximum tasks running at once. Positive integer or Infinity. Default 4. */
  concurrency?: number
  signal?: AbortSignal
  /** Optional allowlist of permitted roles. */
  roles?: readonly string[]
  /** Progress callback. Exceptions thrown by it are ignored. */
  onEvent?: (event: OrchestrateEvent) => void
}

export type OrchestrationErrorCode =
  | 'INVALID_TASKS' | 'INVALID_TASK' | 'DUPLICATE_ID' | 'INVALID_ROLE' | 'INVALID_HOST'
  | 'UNKNOWN_DEPENDENCY' | 'CYCLE' | 'INVALID_CONCURRENCY' | 'INVALID_WORKER'

export class OrchestrationError extends Error {
  code: OrchestrationErrorCode
  constructor(code: OrchestrationErrorCode, message: string) {
    super(message)
    this.name = 'OrchestrationError'
    this.code = code
  }
}

export const DEFAULT_CONCURRENCY = 4
const HOSTS: readonly string[] = ['codex', 'claude']

const fail = (code: OrchestrationErrorCode, message: string): never => {
  throw new OrchestrationError(code, message)
}
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/** Validates tasks and returns them in a topological order. Throws OrchestrationError. */
export function validateTasks(tasks: unknown, roles?: readonly string[]): OrchestrateTask[] {
  if (!Array.isArray(tasks)) fail('INVALID_TASKS', 'tasks must be an array')
  const list = tasks as unknown[]
  const byId = new Map<string, OrchestrateTask>()
  const allowed = roles ? new Set(roles) : null
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') fail('INVALID_TASK', 'task must be an object')
    const t = raw as Record<string, unknown>
    if (!isText(t.id)) fail('INVALID_TASK', 'task id must be a non-empty string')
    const id = t.id as string
    if (byId.has(id)) fail('DUPLICATE_ID', `duplicate task id: ${id}`)
    if (!isText(t.role)) fail('INVALID_ROLE', `task ${id}: role must be a non-empty string`)
    if (allowed && !allowed.has(t.role as string)) fail('INVALID_ROLE', `task ${id}: role not allowed: ${t.role}`)
    if (typeof t.host !== 'string' || !HOSTS.includes(t.host)) fail('INVALID_HOST', `task ${id}: host must be "codex" or "claude"`)
    if (typeof t.prompt !== 'string') fail('INVALID_TASK', `task ${id}: prompt must be a string`)
    if (!Array.isArray(t.dependsOn) || !t.dependsOn.every(isText)) fail('INVALID_TASK', `task ${id}: dependsOn must be an array of ids`)
    if(t.needsInput!==undefined&&typeof t.needsInput!=='boolean')fail('INVALID_TASK','invalid input flag')
    if(t.exclusive!==undefined&&(!Array.isArray(t.exclusive)||!t.exclusive.every(isText)))fail('INVALID_TASK','invalid resource keys')
    byId.set(id, Object.freeze({
      ...(t.needsInput===true?{needsInput:true}:{}),
      ...(Array.isArray(t.exclusive)?{exclusive:Object.freeze([...new Set(t.exclusive)]) as string[]}:{}),
      id, role: t.role as string, host: t.host as Host, prompt: t.prompt as string,
      dependsOn: Object.freeze([...new Set(t.dependsOn as string[])]) as string[],
    }))
  }
  for (const t of byId.values()) {
    for (const d of t.dependsOn) if (!byId.has(d)) fail('UNKNOWN_DEPENDENCY', `task ${t.id}: unknown dependency ${d}`)
  }
  // Kahn's algorithm (iterative, safe for deep chains).
  const indegree = new Map<string, number>()
  const dependents = new Map<string, string[]>()
  for (const t of byId.values()) {
    indegree.set(t.id, t.dependsOn.length)
    for (const d of t.dependsOn) (dependents.get(d) ?? dependents.set(d, []).get(d)!).push(t.id)
  }
  const queue = [...byId.keys()].filter(id => indegree.get(id) === 0)
  const order: OrchestrateTask[] = []
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    order.push(byId.get(id)!)
    for (const n of dependents.get(id) ?? []) {
      const left = indegree.get(n)! - 1
      indegree.set(n, left)
      if (left === 0) queue.push(n)
    }
  }
  if (order.length !== byId.size) {
    // Walk dependencies among remaining nodes until one repeats to report a concrete cycle.
    const remaining = new Set([...byId.keys()].filter(id => indegree.get(id)! > 0))
    const path: string[] = []
    const seen = new Map<string, number>()
    let cur = remaining.values().next().value as string
    while (!seen.has(cur)) {
      seen.set(cur, path.length)
      path.push(cur)
      cur = byId.get(cur)!.dependsOn.find(d => remaining.has(d))!
    }
    const cycle = [...path.slice(seen.get(cur)!), cur]
    fail('CYCLE', `dependency cycle: ${cycle.join(' -> ')}`)
  }
  return order
}

export async function orchestrate(
  tasks: OrchestrateTask[],
  worker: Worker,
  options: OrchestrateOptions = {},
): Promise<OrchestrateResult> {
  if (typeof worker !== 'function') fail('INVALID_WORKER', 'worker must be a function')
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY
  if (!(concurrency === Infinity || (Number.isInteger(concurrency) && concurrency >= 1))) {
    fail('INVALID_CONCURRENCY', 'concurrency must be a positive integer or Infinity')
  }
  const sorted = validateTasks(tasks, options.roles)
  // Preserve caller order for scheduling priority among ready tasks.
  const inputOrder = new Map<string, number>(tasks.map((t, i): [string, number] => [t.id, i]))
  const queue = [...sorted].sort((a, b) => inputOrder.get(a.id)! - inputOrder.get(b.id)!)
  const byId = new Map<string, OrchestrateTask>(sorted.map((t): [string, OrchestrateTask] => [t.id, t]))
  const dependents = new Map<string, string[]>()
  for (const t of sorted) for (const d of t.dependsOn) (dependents.get(d) ?? dependents.set(d, []).get(d)!).push(t.id)

  const outcomes: Record<string, TaskOutcome> = Object.create(null)
  for (const t of sorted) outcomes[t.id] = {id: t.id, role: t.role, host: t.host, status: 'pending'}
  const order: string[] = []
  const emit = (e: OrchestrateEvent) => {
    try { options.onEvent?.(e) } catch { /* observer errors must not break orchestration */ }
  }
  const result = (status: OrchestrateResult['status']): OrchestrateResult => ({status, order, tasks: {...outcomes}})

  const run = new AbortController()
  const external = options.signal
  let running = 0
  let settled = false

  return new Promise<OrchestrateResult>(resolve => {
    const finish = (status: OrchestrateResult['status']) => {
      if (settled) return
      settled = true
      external?.removeEventListener('abort', onAbort)
      resolve(result(status))
    }
    const onAbort = () => {
      if (settled) return
      run.abort(external?.reason)
      const now = Date.now()
      for (const t of queue) {
        const o = outcomes[t.id]
        if (o.status === 'pending' || o.status === 'running') {
          if (o.status === 'running') o.endedAt = now
          o.status = 'cancelled'
          emit({type: 'cancelled', id: t.id})
        }
      }
      // Do not wait for non-cooperative workers; their late results are ignored.
      finish('cancelled')
    }
    const skipDependents = (failedId: string) => {
      const stack = [...(dependents.get(failedId) ?? [])]
      while (stack.length) {
        const id = stack.pop()!
        const o = outcomes[id]
        if (o.status !== 'pending') continue
        o.status = 'skipped'
        o.blockedBy = failedId
        emit({type: 'skipped', id, blockedBy: failedId})
        stack.push(...(dependents.get(id) ?? []))
      }
    }
    // Canonical resource keys supplied by the scheduler, local to this invocation.
    const held=new Set<string>()
    const ready = (t: OrchestrateTask) =>
      !(t.exclusive??[]).some(key=>held.has(key))&&
      outcomes[t.id].status === 'pending' && t.dependsOn.every(d => outcomes[d].status === 'succeeded')
    const start = (t: OrchestrateTask) => {
      const o = outcomes[t.id]
      o.dependencies = t.dependsOn.map(id=>({id,host:outcomes[id].host}))
      o.status = 'running'
      for(const key of t.exclusive??[])held.add(key)
      o.startedAt = Date.now()
      running++
      emit({type: 'start', id: t.id})
      const deps: Record<string, string> = Object.create(null)
      for (const d of t.dependsOn) deps[d] = outcomes[d].output!
      Object.freeze(deps)
      Promise.resolve()
        .then(() => {
          run.signal.throwIfAborted()
          return worker(byId.get(t.id)!, deps, run.signal)
        })
        .then(
          output => {
            if (typeof output !== 'string') throw new TypeError(`worker returned ${typeof output}, expected string`)
            return output
          },
        )
        .then(
          output => {
            if (settled) return
            o.status = 'succeeded'
            o.output = output
            o.endedAt = Date.now()
            order.push(t.id)
            emit({type: 'succeeded', id: t.id, output})
          },
          (err: unknown) => {
            if (settled) return
            o.status = 'failed'
            o.error = err instanceof Error ? err.message : String(err)
            o.endedAt = Date.now()
            order.push(t.id)
            emit({type: 'failed', id: t.id, error: o.error})
            skipDependents(t.id)
          },
        )
        .finally(() => {
          for(const key of t.exclusive??[])held.delete(key)
          running--
          if (!settled) pump()
        })
    }
    const pump = () => {
      if (settled) return
      for (const t of queue) {
        if (settled || running >= concurrency) break
        if (ready(t)) start(t)
      }
      if (running > 0) return
      // Nothing running and nothing startable: everything is terminal.
      const statuses = Object.values(outcomes).map(o => o.status)
      finish(statuses.every(s => s === 'succeeded') ? 'succeeded' : 'failed')
    }

    if (external?.aborted) {
      for (const t of queue) { outcomes[t.id].status = 'cancelled'; emit({type: 'cancelled', id: t.id}) }
      finish('cancelled')
      return
    }
    for(const t of sorted)if(t.needsInput&&outcomes[t.id].status==='pending'){
      const o=outcomes[t.id]
      o.status='skipped'
      o.error='Input required'
      o.blockedBy=t.id
      emit({type:'skipped',id:t.id,blockedBy:t.id})
      skipDependents(t.id)
    }
    if(external?.aborted){onAbort();return}
    external?.addEventListener('abort', onAbort, {once: true})
    pump()
  })
}
