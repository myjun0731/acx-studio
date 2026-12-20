"""Offline checks. All cache and history paths belong to a disposable directory."""
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import acx_auto as auto


class History(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        overrides = patch.multiple(auto, root=self.home/'.codex', history=self.home/'history.jsonl')
        overrides.start()
        self.addCleanup(overrides.stop)
        self.cache = auto.root/'plugins/cache/acx-studio/demo'
        self.source = self.home/'source'
        self.source.mkdir()
        (self.source/'SKILL.md').write_text('new')
        self.old = self.cache/'1.0.0'
        self.old.mkdir(parents=True)
        (self.old/'SKILL.md').write_text('old')

    def rows(self):
        return [json.loads(line) for line in auto.history.read_text().splitlines()]

    def test_no_overlap(self):
        with self.assertRaises(OSError):
            auto.locked(lambda: auto.locked(lambda: None))
        self.assertEqual(auto.locked(lambda: 1),1)

    def test_update(self):
        with patch.object(auto, 'run', side_effect=lambda *_: auto.shutil.copytree(self.source, self.cache/'1.0.1')):
            self.assertEqual(auto.install(self.source, 'demo', '1.0.1'), 1)
            self.assertEqual(auto.install(self.source, 'demo', '1.0.1'), 0)
        self.assertEqual([(r['before'], r['after'], r['outcome']) for r in self.rows()],
                         [('1.0.0', '1.0.1', 'updated'), ('1.0.1', '1.0.1', 'unchanged')])

    def test_marketplace_refresh(self):
        prior=auto.inventory()
        auto.shutil.copytree(self.source,self.cache/'1.0.1')
        self.assertEqual(auto.install(self.source,'demo','1.0.1',prior),1)
        self.assertEqual(self.rows()[0]['before'],'1.0.0')

    def test_rollback(self):
        def fail(*_):
            (self.old/'SKILL.md').write_text('corrupt')
            raise RuntimeError('private failure text')
        with patch.object(auto, 'run', side_effect=fail):
            with self.assertRaises(RuntimeError):
                auto.install(self.source, 'demo', '1.0.1')
        row = self.rows()[0]
        self.assertEqual(row['outcome'], 'cache-restored')
        self.assertEqual(row['before'], row['after'])
        self.assertEqual((self.old/'SKILL.md').read_text(), 'old')
        self.assertTrue(row['backup'])
        self.assertNotIn('private failure text', auto.history.read_text())

    def test_exact_payload(self):
        for rel in ('.in_use/123', '__pycache__/mod.cpython-312.pyc'):
            f = self.old/rel
            f.parent.mkdir()
            f.touch()
        self.assertFalse(auto.valid(self.source, self.old))
        (self.old/'SKILL.md').write_text('new')
        self.assertTrue(auto.valid(self.source, self.old))
        for rel in ('obsolete.cjs', '.in_use/run.py', '__pycache__/extra.js'):
            extra = self.old/rel
            extra.touch()
            self.assertFalse(auto.valid(self.source, self.old))
            extra.unlink()
        (self.old/'SKILL.md').unlink()
        self.assertFalse(auto.valid(self.source, self.old))

    def test_same_version_repair(self):
        (self.old/'obsolete.cjs').touch()
        with patch.object(auto, 'run', side_effect=lambda *_: auto.shutil.copytree(self.source, self.old)):
            self.assertEqual(auto.install(self.source, 'demo', '1.0.0'), 1)
            self.assertFalse((self.old/'obsolete.cjs').exists())
            self.assertEqual(self.rows()[0]['differences'], dict(extra=1,modified=1,missing=0))
            self.assertEqual(auto.install(self.source, 'demo', '1.0.0'), 0)

    @unittest.skipUnless(os.name == 'nt', 'Windows junction')
    def test_junction(self):
        link = self.old/'junction'
        subprocess.run(['cmd.exe','/d','/c','mklink','/J',str(link),str(self.source)],
                       check=True, stdout=subprocess.DEVNULL)
        try:
            with self.assertRaises(RuntimeError):
                auto.valid(self.source, self.old)
        finally:
            link.rmdir()
        self.assertTrue((self.source/'SKILL.md').exists())

    def test_partial_retry(self):
        (auto.root/'config.toml').write_text(
            '[marketplaces.acx-studio]\nsource_type="git"\nsource="https://github.com/myjun0731/acx-studio.git"\nref="main"')
        items = []
        for name in ('first','demo','last'):
            src = auto.root/'.tmp/marketplaces/acx-studio/plugins'/name
            (src/'.codex-plugin').mkdir(parents=True)
            (src/'.codex-plugin/plugin.json').write_text('{"version":"1.0.1"}')
            (src/'SKILL.md').write_text('new')
            items.append(dict(name=name, enabled=True, pluginId=name+'@acx-studio',
                              version='1.0.0', source={'path':str(src)}))
        adds = []
        def cli(action, *args):
            if action == 'list':
                return {'installed':items}
            if action == 'add':
                name = args[0].split('@')[0]
                adds.append(name)
                if name == 'demo' and adds.count(name) == 1:
                    (self.old/'SKILL.md').write_text('bad')
                    raise RuntimeError('private failure')
                item = next(x for x in items if x['name'] == name)
                auto.shutil.copytree(item['source']['path'], self.cache.parent/name/'1.0.1')
                item['version'] = '1.0.1'
        with patch.object(auto,'run',side_effect=cli):
            with self.assertRaises(auto.PartialUpdate):
                auto.main()
            status = (self.home/'acx-studio-auto.status').read_text()
            self.assertIn('plugin=demo completed=1 updated=1 pending=1 cache=1.0.0 active=matched', status)
            self.assertNotIn('private failure',status)
            self.assertEqual([r['outcome'] for r in self.rows()],['updated','cache-restored','not-run'])
            self.assertEqual((self.old/'SKILL.md').read_text(),'old')
            self.assertEqual(auto.update(),'OK checked=3 updated=2')
            self.assertEqual(adds,['first','demo','demo','last'])

    def test_legacy_market_is_isolated(self):
        legacy = auto.root/'plugins/cache/acx/legacy/2.0.0'
        legacy.mkdir(parents=True)
        self.assertNotIn('legacy', auto.inventory())
        (auto.root/'config.toml').write_text('[marketplaces.acx]\nsource_type="git"')
        with patch.object(auto, 'run') as run:
            with self.assertRaises(KeyError):
                auto.update()
            run.assert_not_called()

    def test_observed(self):
        f = self.home/'.claude/plugins/installed_plugins.json'
        f.parent.mkdir(parents=True)
        for version in ['1.0.0', '1.0.0', '1.1.0']:
            f.write_text(json.dumps({'plugins': {'demo@acx': [{'scope': 'user', 'version': '8.0.0'}], 'demo@acx-studio': [{'scope': 'user', 'version': version}]}}))
            auto.observe_claude()
        self.assertEqual(len(self.rows()), 2)
        self.assertEqual(self.rows()[-1]['before'], '1.0.0')
        self.assertEqual(self.rows()[-1]['outcome'], 'observed')


if __name__ == '__main__':
    unittest.main()
