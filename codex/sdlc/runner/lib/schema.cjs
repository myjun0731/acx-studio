'use strict'
// Minimal JSON Schema (2020-12 subset) validator for the acx sdlc contract schemas (design 4.4, D7: no external packages).
// Supported: type, enum, const, required, properties, additionalProperties (bool or schema), items, minItems,
// minLength, pattern, minimum, allOf, if/then/else, $ref to #/$defs/<name>. Anything else in a schema is ignored,
// so scripts/sync_runner.cjs --check refuses schema keywords outside this list (see KNOWN).
const fs = require('node:fs')
const path = require('node:path')

const KNOWN = new Set(['$schema', '$id', '$comment', 'title', 'description', '$defs', 'type', 'enum', 'const', 'required',
  'properties', 'additionalProperties', 'items', 'minItems', 'minLength', 'pattern', 'minimum', 'allOf', 'if', 'then', 'else', '$ref'])

function typeOf(v) {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number'
  return typeof v
}

function typeOk(v, t) {
  const actual = typeOf(v)
  return (Array.isArray(t) ? t : [t]).some((x) => x === actual || (x === 'number' && actual === 'integer'))
}

function equal(a, b) { return JSON.stringify(a) === JSON.stringify(b) }

function check(schema, value, root, at, errors) {
  if (schema === true || schema === undefined) return
  if (schema === false) { errors.push(`${at}: not allowed`); return }
  if (schema.$ref) {
    const m = /^#\/\$defs\/(.+)$/.exec(schema.$ref)
    if (!m || !root.$defs || !root.$defs[m[1]]) { errors.push(`${at}: unresolved $ref ${schema.$ref}`); return }
    check(root.$defs[m[1]], value, root, at, errors)
  }
  if (schema.type !== undefined && !typeOk(value, schema.type)) { errors.push(`${at}: expected ${[].concat(schema.type).join('|')}, got ${typeOf(value)}`); return }
  if (schema.const !== undefined && !equal(schema.const, value)) errors.push(`${at}: must be ${JSON.stringify(schema.const)}`)
  if (schema.enum && !schema.enum.some((e) => equal(e, value))) errors.push(`${at}: ${JSON.stringify(value)} not in ${JSON.stringify(schema.enum)}`)
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at}: shorter than ${schema.minLength}`)
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) errors.push(`${at}: does not match ${schema.pattern}`)
  }
  if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below ${schema.minimum}`)
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: fewer than ${schema.minItems} items`)
    if (schema.items !== undefined) value.forEach((v, i) => check(schema.items, v, root, `${at}[${i}]`, errors))
  }
  if (typeOf(value) === 'object') {
    for (const k of schema.required || []) if (!Object.prototype.hasOwnProperty.call(value, k)) errors.push(`${at}: missing ${k}`)
    const props = schema.properties || {}
    for (const [k, v] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(props, k)) check(props[k], v, root, `${at}.${k}`, errors)
      else if (schema.additionalProperties === false) errors.push(`${at}: unexpected property ${k}`)
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') check(schema.additionalProperties, v, root, `${at}.${k}`, errors)
    }
  }
  for (const s of schema.allOf || []) check(s, value, root, at, errors)
  if (schema.if !== undefined) {
    const probe = []
    check(schema.if, value, root, at, probe)
    if (!probe.length) check(schema.then, value, root, at, errors)
    else if (schema.else !== undefined) check(schema.else, value, root, at, errors)
  }
}

function validate(schema, value) {
  const errors = []
  check(schema, value, schema, '$', errors)
  return errors
}

function unknownKeywords(schema, at = '$', out = []) {
  if (!schema || typeof schema !== 'object') return out
  for (const [k, v] of Object.entries(schema)) {
    if (!KNOWN.has(k)) { out.push(`${at}.${k}`); continue }
    if (k === 'properties' || k === '$defs') for (const [pk, pv] of Object.entries(v)) unknownKeywords(pv, `${at}.${k}.${pk}`, out)
    else if (k === 'allOf') v.forEach((s, i) => unknownKeywords(s, `${at}.allOf[${i}]`, out))
    else if (['items', 'if', 'then', 'else'].includes(k) || (k === 'additionalProperties' && typeof v === 'object')) unknownKeywords(v, `${at}.${k}`, out)
  }
  return out
}

const SCHEMA_DIR = path.join(__dirname, '..', 'schemas')
const cache = new Map()
function load(name) {
  if (!cache.has(name)) cache.set(name, JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, name), 'utf8')))
  return cache.get(name)
}

module.exports = { validate, unknownKeywords, load, SCHEMA_DIR }
