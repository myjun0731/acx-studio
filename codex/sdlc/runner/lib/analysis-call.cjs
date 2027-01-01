'use strict'
// Only the parent owns reservations and writes receipts.
const { parentPort, workerData } = require('node:worker_threads')
const { adapter, opts } = workerData
parentPort.postMessage(require('./adapters.cjs').call(adapter, opts))
