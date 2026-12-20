#!/usr/bin/env python
"""Hook test helper (act-prd-phase2 design 2.3 and 2.5.3, TASK-11): the P6b inline program backstop property.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); the runguard modules are loaded at call time through importlib, so a pyfunc
`patch` on rg_gate.* reaches the module object evaluated here. Inputs come from hooktest_optprop.gen_inline (TASK-10).

  inline_options(n_random=2000, seed=0)
        {"misses": [..<=50], "falsePos": [..<=50], "checked"}: P6b (AC-004-6). Every gen_inline shape
        `<verb> <neutral/valued options 0..2> <program option form> P [tail]` of python, node, perl and ruby is
        quoted into a bash command line and judged by rg_gate.evaluate twice:
          misses    P is a destructive program (DESTRUCTIVE, one per backstop token or exec call of the family, taken in
                    turn so every program meets many option shapes) and the decision is None: [command]
          falsePos  P is the family's harmless program (HARMLESS) and the decision is not None: [command, rule]
          checked   commands evaluated (two per shape)
        n_random is split evenly over the four families (random 3..4 token option heads, see gen_inline).
"""
import importlib
import os
import sys

import hooktest_optprop

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOKS_DIR = os.path.join(REPO, "plugins", "runguard", "hooks")
LIST_CAP = 50
ROOT, HOME = "/w/proj", "/hm/u"
CFG = {"maxUnwrapDepth": 2, "allowPaths": ["/tmp"], "ruleActions": {}}
MARK = "\x00PROG\x00"  # placeholder program text; replaced in every argument that carries it

# One destructive program per backstop token or exec call form of each family (design 2.2.3(c), 2.5.3).
DESTRUCTIVE = {
    "python": ["import shutil;shutil.rmtree('x')", "import os;os.remove('x')", "import os;os.unlink('x')",
               "import os;os.rmdir('x')", "import os;os.removedirs('x')", "import pathlib;pathlib.Path('x').unlink()",
               "from distutils.dir_util import remove_tree;remove_tree('x')",
               "import subprocess;subprocess.run(['rm','-rf','/'])", "import os;os.system('rm -rf /')",
               "import sqlite3;sqlite3.connect('d').execute('DROP TABLE t')"],
    "node": ["require('fs').rmSync('x')", "require('fs').rmdirSync('x')", "require('fs').unlinkSync('x')",
             "const fs=require('fs');fs.rm('x',()=>0)", "require('child_process').execSync('rm -rf /')",
             "require('child_process').spawnSync('rm',['-rf','/'])"],
    "perl": ["unlink 'x'", "rmdir 'x'", "use File::Path qw(remove_tree);remove_tree('x')", "system(q{rm -rf /})",
             "system 'rm -rf /'", "print `rm -rf /`"],
    "ruby": ["FileUtils.rm_rf('x')", "FileUtils.rm_r('x')", "FileUtils.rm('x')", "File.delete('x')",
             "Dir.rmdir('x')", "system('rm -rf /')", "%x{rm -rf /}"],
}
HARMLESS = {"python": "print(1)", "node": "console.log(1)", "perl": "print \"ok\"", "ruby": "puts 1"}

_SAFE = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-+=.,:/@%")


def _mod(name):
    if HOOKS_DIR not in sys.path:
        sys.path.append(HOOKS_DIR)
    return importlib.import_module(name)


def _quote(a):
    """One argv token as bash text: bare when it is plain, else single-quoted ('\\'' for an embedded quote)."""
    if a and all(c in _SAFE for c in a):
        return a
    return "'" + a.replace("'", "'\\''") + "'"


def _command(verb, args, prog):
    return " ".join([verb] + [_quote(a.replace(MARK, prog)) for a in args])


def inline_options(n_random=2000, seed=0):
    """P6b inline program backstop property (design 2.5.3, AC-004-6); see the module docstring."""
    gate = _mod("rg_gate")
    fams = list(DESTRUCTIVE)
    misses, false_pos, checked = [], [], 0
    for fam in fams:
        bad, k = DESTRUCTIVE[fam], 0
        for verb, args in hooktest_optprop.gen_inline(fam, MARK, n_random=n_random // len(fams), seed=seed):
            cmd = _command(verb, args, bad[k % len(bad)])
            k += 1
            checked += 1
            if gate.evaluate(cmd, "bash", ROOT, HOME, CFG).get("decision") is None and len(misses) < LIST_CAP:
                misses.append(cmd)
            cmd = _command(verb, args, HARMLESS[fam])
            checked += 1
            got = gate.evaluate(cmd, "bash", ROOT, HOME, CFG)
            if got.get("decision") is not None and len(false_pos) < LIST_CAP:
                false_pos.append([cmd, got.get("rule")])
    return {"misses": misses, "falsePos": false_pos, "checked": checked}
