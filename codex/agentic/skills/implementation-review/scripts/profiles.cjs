"use strict";

const NODE_EXTS = new Set(['.js', '.ts', '.cjs', '.mjs']);

function commands(ext, files) {
  if (typeof ext !== 'string') throw new TypeError('ext must be a string');
  if (!Array.isArray(files) || files.some((f) => typeof f !== 'string' || f === '' || f.includes('\0'))) {
    throw new TypeError('files must be an array of non-empty strings');
  }
  const check = 'Check' + ext;
  if (ext === '.py') {
    const code = "import pathlib,sys\nfor p in sys.argv[1:]:\n    compile(pathlib.Path(p).read_bytes(), p, 'exec')";
    const cmds = [];
    if (files.length) cmds.push(['python', '-B', '-c', code, ...files]);
    cmds.push(['python', '-B', check]);
    return cmds;
  }
  if (NODE_EXTS.has(ext)) {
    // Node 24 patch versions differ in how --check handles raw TypeScript.
    const syntax = [
      "const src=require('node:fs').readFileSync(process.argv[1],'utf8');",
      "const js=require('node:module').stripTypeScriptTypes(src);",
      "const r=require('node:child_process').spawnSync(process.execPath,['--check','--input-type=module'],{input:js,stdio:['pipe','inherit','inherit']});",
      "process.exitCode=r.status??1;"
    ].join('');
    const cmds = files.map((f) => ext==='.ts'
      ? [process.execPath,'-e',syntax,'--',f]
      : [process.execPath, '--check', '--', f]);
    cmds.push([process.execPath, check]);
    return cmds;
  }
  throw new Error('Unsupported extension: ' + ext);
}

module.exports = { commands };
