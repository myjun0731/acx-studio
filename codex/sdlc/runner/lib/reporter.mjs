// node --test reporter for the acx test gate (design 4.3): one JSON line per finished test or suite.
// Used as `node --test --test-reporter=<file URL of this module> --test-reporter-destination=<file>`.
export default async function * acxReporter (source) {
  for await (const e of source) {
    if (e.type !== 'test:pass' && e.type !== 'test:fail') continue
    const d = e.data || {}
    const err = d.details && d.details.error
    const cause = err && err.cause
    yield JSON.stringify({
      ok: e.type === 'test:pass',
      name: String(d.name),
      nesting: d.nesting,
      file: d.file || null,
      type: (d.details && d.details.type) || 'test',
      skip: !!d.skip,
      todo: !!d.todo,
      failureType: (err && err.failureType) || null,
      cause: cause ? { name: cause.name || null, code: cause.code || null, message: String(cause.message || '').slice(0, 300) } : null,
    }) + '\n'
  }
}
