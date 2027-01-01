'use strict'
// Local, trusted callers only. Commands with side effects still run via acx.cjs.
// State functions take (root, slug, options) and retain the existing writer lock.
function expose(name, keys) {
  const mod = require('./lib/' + name + '.cjs')
  return Object.freeze(Object.fromEntries(keys.map(key => {
    if (typeof mod[key] !== 'function') throw Error('Missing runner export: ' + name + '.' + key)
    return [key, mod[key]]
  })))
}
const constants = require('./schemas/constants.json')
module.exports = Object.freeze({
  version: 1,
  cli: require.resolve('./acx.cjs'),
  stages: Object.freeze([...constants.stages]),
  exit: Object.freeze({...constants.exitCodes}),
  state: expose('state', ['init','preview','approve','verify','load','analyze']),
  dashboard: expose('dashboard', ['clean','snapshot']),
  ledger: expose('ledger', ['file','rows','calls','usage','sha']),
  usage: expose('usage', ['summarize']),
  guard: expose('guard', ['check']),
  adapters: expose('adapters', ['call']),
  cross: expose('cross', ['summary']),
  external: expose('external', ['send'])
})
