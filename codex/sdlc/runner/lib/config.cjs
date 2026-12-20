'use strict'
// Project settings acx.config.json (design D9, 10.2: agt agt.config.json renamed, agt fields kept, plus crossReview and roles)
// and the export consent (design D5 "code export consent"). The consent lives outside the working tree, in
// `git rev-parse --git-path acx/consent.json`, and is written only by `acx config consent --grant` from an interactive
// terminal: a file a model can edit (acx.config.json) never turns external calls on by itself.
const fs = require('node:fs')
const path = require('node:path')
const { AcxError, git, gitPath, readJson, writeJsonAtomic, now } = require('./util.cjs')

const FILE = 'acx.config.json'
const MAX_BYTES = 64 * 1024
const ALLOWED = new Set(['budget', 'limit', 'policy', 'rules', 'inheritRules', 'taskDefaults', 'templates', 'models', 'crossReview', 'roles', 'profiles', 'defaultProfile'])
const ROLES = ['manager', 'author', 'implementer', 'verifier', 'reviewer']
const ADAPTERS = ['session', 'claude-cli', 'codex-cli']
// Adapters this runner version can call (M3b: the external adapters, lib/adapters.cjs).
const IMPLEMENTED = new Set(['session', 'claude-cli', 'codex-cli'])
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)

function file(root) { return path.join(root, FILE) }

function readRaw(root) {
  const p = file(root)
  let st
  try { st = fs.lstatSync(p) } catch { return null }
  if (st.isSymbolicLink()) throw new AcxError(`${FILE} must not be a symlink`, 2)
  if (!st.isFile()) throw new AcxError(`${FILE} must be a regular file`, 2)
  if (st.size > MAX_BYTES) throw new AcxError(`${FILE} exceeds 64KiB`, 2)
  let raw
  try { raw = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, '')) } catch (e) { throw new AcxError(`invalid JSON in ${FILE}: ${e.message}`, 2) }
  if (!isObj(raw)) throw new AcxError(`${FILE} must contain a JSON object`, 2)
  return raw
}

function positive(v) { return typeof v === 'number' && Number.isFinite(v) && v > 0 }

// Returns { settings, problems[] }: problems are invalid fields (the file is still usable for what is valid).
function checkBase(raw) {
  const problems = []
  const s = { budget: 12000, limit: 2, policy: {}, crossReview: { enabled: true, allowExternal: false }, roles: {} }
  if (!raw) return { settings: s, problems, present: false }
  for (const k of Object.keys(raw)) if (!ALLOWED.has(k)) problems.push(`unsupported field: ${k}`)
  if (has(raw, 'budget')) { if (Number.isSafeInteger(raw.budget) && raw.budget > 0) s.budget = raw.budget; else problems.push('budget must be a positive safe integer') }
  if (has(raw, 'limit')) { if (Number.isSafeInteger(raw.limit) && raw.limit >= 1 && raw.limit <= 5) s.limit = raw.limit; else problems.push('limit must be an integer from 1 to 5') }
  if (has(raw, 'policy')) {
    if (!isObj(raw.policy)) problems.push('policy must be an object')
    else {
      const cap = raw.policy.maxPromptBytes
      if (has(raw.policy, 'maxPromptBytes') && !(Number.isSafeInteger(cap) && cap > 0)) problems.push('policy.maxPromptBytes must be a positive integer')
      for (const k of ['totalUSD', 'perCallUSD']) if (has(raw.policy, k) && !positive(raw.policy[k])) problems.push(`policy.${k} must be a positive number`)
      if (positive(raw.policy.totalUSD) && positive(raw.policy.perCallUSD) && raw.policy.perCallUSD > raw.policy.totalUSD) problems.push('policy.perCallUSD is above policy.totalUSD')
      // tokenUSD: dollars per million tokens for an adapter that reports no dollar cost (codex-cli), so the ledger charges an
      // estimate from the token counts instead of the whole per-call limit. The user sets the prices; acx ships none.
      if (has(raw.policy, 'tokenUSD')) {
        const t = raw.policy.tokenUSD
        if (!isObj(t)) problems.push('policy.tokenUSD must be an object: { "<adapter>": { "inputPerMTok": n, "outputPerMTok": n } }')
        else for (const [a, p] of Object.entries(t)) {
          if (!ADAPTERS.includes(a) || a === 'session') problems.push(`policy.tokenUSD.${a}: unknown external adapter`)
          else if (!isObj(p) || Object.keys(p).some((k) => !['inputPerMTok', 'outputPerMTok'].includes(k)) || !positive(p.inputPerMTok) || !positive(p.outputPerMTok)) problems.push(`policy.tokenUSD.${a} needs inputPerMTok and outputPerMTok (positive dollars per million tokens) and nothing else`)
        }
      }
      s.policy = raw.policy
    }
  }
  if (has(raw, 'crossReview')) {
    const cr = raw.crossReview
    // v0.10 spelling: "crossReview": false means { enabled: false } (design D5)
    if (cr === false) s.crossReview = { enabled: false, allowExternal: false }
    else if (cr === true) s.crossReview = { enabled: true, allowExternal: false }
    else if (isObj(cr)) {
      for (const k of Object.keys(cr)) if (!['enabled', 'allowExternal'].includes(k)) problems.push(`unsupported field: crossReview.${k}`)
      for (const k of ['enabled', 'allowExternal']) if (has(cr, k) && typeof cr[k] !== 'boolean') problems.push(`crossReview.${k} must be a boolean`)
      s.crossReview = { enabled: cr.enabled !== false, allowExternal: cr.allowExternal === true }
    } else problems.push('crossReview must be an object')
  }
  if (has(raw, 'roles')) {
    if (!isObj(raw.roles)) problems.push('roles must be an object')
    else {
      for (const [r, a] of Object.entries(raw.roles)) {
        if (!ROLES.includes(r)) problems.push(`roles.${r}: unknown role (${ROLES.join(', ')})`)
        else if (r === 'verifier') problems.push('roles.verifier: the verifier is the runner itself (it runs commands, no model)')
        else if (!ADAPTERS.includes(a)) problems.push(`roles.${r}: unknown adapter ${JSON.stringify(a)} (${ADAPTERS.join(', ')})`)
        else s.roles[r] = a
      }
    }
  }
  for (const k of ['rules', 'templates', 'taskDefaults', 'models']) if (has(raw, k)) s[k] = raw[k]
  return { settings: s, problems, present: true }
}

function check(raw, profile) { return require('./profiles.cjs').resolve(raw, profile, checkBase) }
function load(root, profile) { return check(readRaw(root), profile) }

// A default added later is a selection rule for new runs, not a migration.
function checkRun(root, snap) {
  const raw = readRaw(root)
  const effective = check(raw, snap.profile)
  if (effective.problems.length) throw new AcxError('Invalid acx.config.json: ' + effective.problems.join('; ') +
    '. Check the profile name and restore the original settings before retrying.', 2)
  const warnings = []
  const problems = []
  const legacy = !snap.profile && effective.profile
  if (snap.profile) require('./profiles.cjs').verify(snap, effective.settings)
  if (!snap.profile) {
    const unknown = ['budget', 'limit'].filter(k => snap[k] === undefined)
    if (unknown.length) warnings.push('Older run: no saved ' + unknown.join(', ') +
      '. Missing limits are not inferred from current settings. Start a new run to apply them.')
    if (snap.configBlob === null && effective.present) warnings.push('This run started without a config file. Keeping the original defaults; external calls are off.')
    const base = checkBase(raw).settings
    const equal = require('node:util').isDeepStrictEqual
    const changed = snap.configBlob === null ? [] : ['roles', 'policy', 'crossReview', 'budget', 'limit'].filter(k => snap[k] !== undefined && !equal(snap[k], base[k]))
    if (changed.length) problems.push('Base settings changed (' + changed.join(', ') + '). Restore the original project settings or start a new run with a different slug.')
    else if (legacy) warnings.push('This run started without a profile. Keeping its saved settings; defaultProfile "' +
      effective.profile + '" applies only to new runs. External calls are off while the configuration differs from the saved snapshot. To use the default, start a new run with a different slug.')
  }
  const head = git(root, ['rev-parse', 'HEAD:' + FILE], { allowFail: true })
  const now = effective.present ? git(root, ['hash-object', '--', FILE], { allowFail: true }) : null
  if (now && head && now !== head && (snap.profile || !onlyProfileChanges(root, head, raw))) {
    problems.push('acx.config.json differs from HEAD: external calls are off for this run. Check the project settings before continuing.')
  }
  return { warnings, problems }
}

function onlyProfileChanges(root, head, raw) {
  const withoutProfiles = ({ profiles, defaultProfile, ...rest }) => rest
  try {
    const original = JSON.parse(git(root, ['cat-file', 'blob', head]).replace(/^\uFEFF/, ''))
    return isObj(original) && require('node:util').isDeepStrictEqual(withoutProfiles(original), withoutProfiles(raw))
  } catch { return false }
}

// The default file (agt "local" preset with the acx fields): no dollar limit, so no external call until the user sets one.
function init(root) {
  const p = file(root)
  if (fs.existsSync(p)) return { file: p, created: false, check: load(root) }
  const settings = { budget: 12000, limit: 2, policy: { localOnly: true }, crossReview: { enabled: true, allowExternal: false } }
  fs.writeFileSync(p, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx' })
  return { file: p, created: true, check: load(root) }
}

function consentFile(root) { return gitPath(root, 'acx/consent.json') }

function readConsent(root) {
  const p = consentFile(root)
  if (!fs.existsSync(p)) return null
  try { const c = readJson(p); return isObj(c) ? c : null } catch { return null }
}

// The consent names the repository it was given for (its top-level path and origin URL), so a copied .git/acx does not
// carry it to another clone.
function identity(root) {
  return { root: path.resolve(root), origin: git(root, ['remote', 'get-url', 'origin'], { allowFail: true }) || null }
}

function grantConsent(root, o = {}) {
  if (!o.interactive) throw new AcxError('acx config consent --grant asks in an interactive terminal only (a model must not grant export consent); run it yourself in a terminal', 2)
  const c = Object.assign({ granted: true, at: now(), scope: 'send this repository\'s content (diffs, specs) to model services other than the current host, within the acx.config.json limits' }, identity(root))
  writeJsonAtomic(consentFile(root), c)
  return c
}

function revokeConsent(root) {
  const p = consentFile(root)
  if (fs.existsSync(p)) fs.rmSync(p)
  return { granted: false }
}

function consentValid(root) {
  const c = readConsent(root)
  if (!c || c.granted !== true) return false
  const id = identity(root)
  return c.root === id.root && (c.origin || null) === id.origin
}

// May this run send repository content to a model service other than the current host? (design D5)
// All of: an implemented external adapter, crossReview.allowExternal in the run's snapshot, the local consent, dollar
// limits, and acx.config.json unchanged from HEAD (an implement step must not turn exports on). Returns every missing item.
function externalCheck(root, st, adapter) {
  const missing = []
  if (!IMPLEMENTED.has(adapter)) missing.push(`adapter ${adapter} is not available in this runner version`)
  const snap = (st && st.config) || {}
  if (!(snap.crossReview && snap.crossReview.allowExternal === true)) missing.push('crossReview.allowExternal is not true in acx.config.json (export not allowed)')
  if (!consentValid(root)) missing.push('no export consent for this repository (acx config consent --grant, in a terminal)')
  if (snap.profile) {
    const effective = load(root, snap.profile)
    if (effective.problems.length) missing.push('invalid profile')
    else {
      try { require('./profiles.cjs').verify(snap, effective.settings) }
      catch (e) { missing.push(e.message) }
    }
  }
  const pol = snap.policy || {}
  if (!positive(pol.totalUSD) || !positive(pol.perCallUSD)) missing.push('no dollar limit (policy.totalUSD and policy.perCallUSD) in acx.config.json')
  const headBlob = git(root, ['rev-parse', 'HEAD:' + FILE], { allowFail: true })
  const nowBlob = fs.existsSync(file(root)) ? git(root, ['hash-object', '--', FILE], { allowFail: true }) : null
  if ((headBlob || null) !== (nowBlob || null)) missing.push('acx.config.json differs from HEAD (changed during the run)')
  if (snap.configBlob !== undefined && (snap.configBlob || null) !== (nowBlob || null)) missing.push('acx.config.json differs from the snapshot taken when the run started')
  // Everything allowed but this process is inside the Codex sandbox (no network, .git read-only): the caller stops and the
  // session runs the same command again outside the sandbox, approved once (design D5 decision (a), 2026-12-16)
  if (!missing.length && adapter !== 'session' && require('./doctor.cjs').inSandbox(root)) return { allowed: false, sandboxed: true, missing: [`calling ${adapter} needs network and writes the call ledger under .git, which the Codex sandbox does not allow`] }
  // the program last: the settings above are the first reason shown (a run with exports off must not read "not installed")
  if (IMPLEMENTED.has(adapter) && adapter !== 'session' && !require('./adapters.cjs').available(adapter, root)) missing.push(`adapter ${adapter}: the ${require('./adapters.cjs').PROGRAM[adapter]} program is not installed or not on PATH`)
  return { allowed: missing.length === 0, missing }
}

module.exports = { FILE, ROLES, ADAPTERS, IMPLEMENTED, load, check, checkRun, init, readConsent, grantConsent, revokeConsent, consentValid, consentFile, externalCheck }
