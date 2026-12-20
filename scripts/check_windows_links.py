"""CI: distinguish a missing OS capability from a silently skipped link check."""
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def run(*args):
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            encoding='utf8', errors='replace')
    print(result.stdout)
    result.check_returncode()
    return result.stdout


def main():
    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp)/'target'
        target.touch()
        try:
            (Path(tmp)/'link').symlink_to(target)
            supported = True
        except OSError as exc:
            if getattr(exc, 'winerror', None) != 1314:
                raise
            supported = False
            print('::warning::File symlink privilege unavailable; inspect skips below')
    cases = ['rgcore.log.symlink', 'sec.l6.outside']
    hooks = run(sys.executable, '-B', 'scripts/test_hooks.py', '-k', cases[0], '-k', cases[1])
    for case in cases:
        match = re.search(r'^(PASS|SKIP) +'+re.escape(case)+r' ', hooks, re.M)
        if not match or (supported and match[1] != 'PASS'):
            raise SystemExit('Missing or unexpectedly skipped: '+case)
    tap = run('node', '--test', '--test-reporter=tap', '--test-name-pattern=a linked untracked',
              'tests/runner/export-policy.test.cjs')
    match = re.search(r'^ok \d+ - a linked untracked.*', tap, re.M)
    if not match or (supported and '# SKIP' in match[0]):
        raise SystemExit('Missing or unexpectedly skipped runner link check')


if __name__ == '__main__':
    main()
