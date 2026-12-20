"""Run with python -B tests/test_docs_modes.py. No user vault or API needed."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / 'plugins/docs/skills/wiki-setup/scripts/docs_mode.py'


class Modes(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.env = dict(os.environ, HOME=str(self.root), USERPROFILE=str(self.root))
        for key in ('ACX_WIKI_DIR', 'ACX_DOCS_MODE'):
            self.env.pop(key, None)

    def call(self, *args, code=0, body=''):
        result = subprocess.run([sys.executable, '-X', 'utf8', str(SCRIPT), *args],
                                cwd=self.root, env=self.env, input=body,
                                encoding='utf8', capture_output=True)
        self.assertEqual(result.returncode, code, result.stdout + result.stderr)
        return json.loads(result.stdout)

    def test_no_wiki(self):
        self.assertEqual(self.call('status')['write'], 'local')
        self.assertEqual(self.call('search', 'empty')['result'], [])
        self.assertFalse((self.root / 'docs').exists())
        for mode in ('auto', 'local', 'hybrid'):
            self.assertEqual(self.call('set', mode)['degraded'], mode == 'hybrid')
            self.call('add', mode, body='메모 ' + mode)
            self.call('add', mode, body='replace', code=2)
            rows = self.call('search', '메모')['result']
            self.assertIn([mode + '.md', 3, '메모 ' + mode], rows)
            self.assertEqual(self.call('check')['result'], [])
        self.call('set', 'wiki', code=2)
        self.call('add', 'blocked', body='x', code=2)
        self.assertFalse((self.root / 'docs/blocked.md').exists())

    def test_links_and_paths(self):
        self.call('init')
        self.call('add', '../outside', body='x', code=2)
        self.call('add', 'one', body='[link](two.md)')
        self.assertEqual(self.call('check', code=1)['result'][0][-1], 'two.md')
        self.call('add', 'two', body='target')
        self.assertEqual(self.call('check')['result'], [])

    def test_routes(self):
        vault = self.root / 'wiki'
        (vault / 'meta').mkdir(parents=True)
        for name in ('meta/index.md', 'CLAUDE.md'):
            (vault / name).touch()
        self.assertEqual(self.call('status')['write'], 'vault')
        self.assertEqual(self.call('--mcp-ready', 'status')['write'], 'obsidian')
        self.call('set', 'hybrid')
        for args, backend in [((), 'vault'), (('--mcp-ready',), 'obsidian')]:
            info = self.call(*args, 'status')
            self.assertEqual([s['kind'] for s in info['sources']], ['local', backend])
        self.env['ACX_DOCS_MODE'] = 'wiki'
        self.assertEqual(self.call('status')['write'], 'vault')
        self.assertEqual(self.call('--mode', 'local', '--mcp-ready', 'status')['write'], 'local')


if __name__ == '__main__':
    unittest.main()
