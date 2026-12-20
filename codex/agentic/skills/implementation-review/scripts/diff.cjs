'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function safeRel(p) {
  if (typeof p !== 'string' || !p) throw new TypeError('Invalid path');
  const n = p.replace(/\\/g, '/');
  if (n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.includes('\0')) throw new Error('Unsafe path: ' + p);
  const parts = n.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..')) throw new Error('Unsafe path: ' + p);
  return parts;
}

function runGit(cwd, left, right) {
  const r = spawnSync('git', [
    '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.quotepath=false',
    '-c', 'color.ui=never', '-c', 'diff.mnemonicPrefix=false',
    'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames',
    '--text', '--no-prefix', '--', left, right
  ], { cwd, shell: false, windowsHide: true, maxBuffer: 1 << 22 });
  if (r.error) throw r.error;
  if (r.status !== 0 && r.status !== 1) {
    throw new Error('git diff failed (' + r.status + '): ' + (r.stderr ? r.stderr.toString('utf8') : ''));
  }
  return r.stdout.toString('utf8');
}

function normalize(out, rel, isNew) {
  if (!out) return '';
  const lines = out.split('\n');
  let inHeader = false;
  const res = [];
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      inHeader = true;
      res.push('diff --git a/' + rel + ' b/' + rel);
      continue;
    }
    if (inHeader) {
      if (line.startsWith('@@')) inHeader = false;
      else if (line.startsWith('--- ')) { res.push(isNew ? '--- /dev/null' : '--- a/' + rel); continue; }
      else if (line.startsWith('+++ ')) { res.push('+++ b/' + rel); continue; }
      else if (line.startsWith('Binary files ')) {
        res.push('Binary files ' + (isNew ? '/dev/null' : 'a/' + rel) + ' and b/' + rel + ' differ');
        continue;
      } else if (/^(rename|copy) (from|to) |^(similarity|dissimilarity) index /.test(line)) continue;
    }
    res.push(line);
  }
  return res.join('\n');
}

function diff(files, before, after) {
  if (!Array.isArray(files) || !Array.isArray(before) || !Array.isArray(after) ||
      files.length !== before.length || files.length !== after.length) {
    throw new TypeError('files, before and after must be arrays of equal length');
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'udiff-'));
  try {
    let result = '';
    for (let i = 0; i < files.length; i++) {
      const parts = safeRel(files[i]);
      const rel = parts.join('/');
      const b = before[i];
      const a = after[i];
      if (b !== null && typeof b !== 'string') throw new TypeError('before[' + i + '] must be string or null');
      if (typeof a !== 'string') throw new TypeError('after[' + i + '] must be string');
      if (b === a) continue;
      const dir = String(i);
      const newAbs = path.join(tmp, dir, 'b', ...parts);
      fs.mkdirSync(path.dirname(newAbs), { recursive: true });
      fs.writeFileSync(newAbs, Buffer.from(a, 'utf8'));
      let left = '/dev/null';
      if (b !== null) {
        const oldAbs = path.join(tmp, dir, 'a', ...parts);
        fs.mkdirSync(path.dirname(oldAbs), { recursive: true });
        fs.writeFileSync(oldAbs, Buffer.from(b, 'utf8'));
        left = 'a/' + rel;
      }
      const out = runGit(path.join(tmp, dir), left, 'b/' + rel);
      const norm = normalize(out, rel, b === null);
      if (norm) result += norm.endsWith('\n') ? norm : norm + '\n';
    }
    return result;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

module.exports = { diff };
