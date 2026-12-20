'use strict'
// Reading the approved analysis document: acceptance criteria ids and the preservation conditions (KEEP, design 4.2).
const fs = require('node:fs')
const path = require('node:path')

// "## 8. Preservation conditions" in the acx analyze template; "## 보존 조건" as written in design 4.2.
const KEEP_HEADING = /^##\s+(?:\d+\.\s*)?(?:Preservation conditions|보존 조건)\b.*$/im

function analysisFile(dir, revision) {
  if (revision > 1) {
    const v = path.join(dir, `01-analysis.v${revision}.md`)
    if (fs.existsSync(v)) return v
  }
  return path.join(dir, '01-analysis.md')
}

function section(text, re) {
  const m = re.exec(text)
  if (!m) return null
  const rest = text.slice(m.index + m[0].length)
  const end = rest.search(/^#{1,2}\s/m)
  return end < 0 ? rest : rest.slice(0, end)
}

// [{id: "KEEP-1", text}] or null when the section is missing.
function parseKeep(text) {
  const body = section(text, KEEP_HEADING)
  if (body === null) return null
  const items = []
  for (const line of body.split(/\r?\n/)) {
    const m = /^\s*[-*]?\s*\**(KEEP-\d+)\**\s*[:：.)-]?\s*(.*)$/.exec(line)
    if (m) items.push({ id: m[1], text: m[2].trim() })
    else if (items.length && /^\s{2,}\S/.test(line)) items[items.length - 1].text += ' ' + line.trim()
  }
  return items
}

function keepText(text) { return section(text, KEEP_HEADING) || '' }

// Acceptance criteria ids in document order (AC-001-1 format of the analyze template), without duplicates.
function parseAcs(text) {
  const seen = new Set()
  const out = []
  for (const m of text.matchAll(/\bAC-(\d{3,})-(\d+)\b/g)) if (!seen.has(m[0])) { seen.add(m[0]); out.push(m[0]) }
  return out
}

module.exports = { analysisFile, parseKeep, keepText, parseAcs, KEEP_HEADING }
