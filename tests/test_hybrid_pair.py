"""Isolated Hybrid pair tests. No personal files or credentials required."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/docs/skills/wiki-setup/scripts'))
import hybrid_pair as hp


class PairTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.project = root / 'project'
        self.vault = root / 'vault'
        self.vault.mkdir()
        self.project.mkdir()
        self.pair = hp.Pair(self.project, self.vault, '회의록', root / 'state')
        self.a, self.b = self.pair.paths

    def fail_second(self, concurrent=False):
        original = hp.replace

        def write(path, old, new):
            if path == self.b:
                if concurrent:
                    self.a.write_bytes(b'external')
                raise PermissionError('simulated lock')
            original(path, old, new)

        with patch.object(hp, 'replace', write):
            with self.assertRaisesRegex(ValueError, 'incomplete' if concurrent else 'Rolled back'):
                self.pair.step('save', b'next')

    def test_create_rollback(self):
        self.fail_second()
        self.assertFalse(self.a.exists() or self.b.exists())
        self.pair.step('save', b'first')

    def test_update_rollback_and_resume(self):
        self.pair.step('save', b'old')
        self.fail_second()
        self.assertEqual([p.read_bytes() for p in self.pair.paths], [b'old'] * 2)
        self.pair.step('save', b'next')
        self.assertEqual(self.pair.step('sync'), 'unchanged')

    def test_preserve_external_edit_on_failure(self):
        self.pair.step('save', b'old')
        self.fail_second(True)
        self.assertEqual(self.a.read_bytes(), b'external')
        self.assertEqual(self.b.read_bytes(), b'old')

    def test_both_directions_then_conflict(self):
        self.pair.step('save', b'first')
        self.a.write_bytes(b'local')
        pending = self.pair.step('sync', stable=())
        self.assertEqual(self.b.read_bytes(), b'first')
        self.assertEqual(self.pair.step('sync', stable=pending), 'to-vault')
        self.b.write_bytes(b'remote')
        self.assertEqual(self.pair.step('sync'), 'to-project')
        self.assertEqual(self.a.read_bytes(), b'remote')
        self.a.write_bytes(b'x')
        self.b.write_bytes(b'y')
        with self.assertRaisesRegex(ValueError, 'Conflict'):
            self.pair.step('sync')
        self.assertEqual([p.read_bytes() for p in self.pair.paths], [b'x', b'y'])

    def test_existing_link_detach_and_missing(self):
        self.b.write_bytes(b'original')
        with self.assertRaises(ValueError):
            self.pair.step('save', b'other')
        self.a.parent.mkdir()
        self.a.write_bytes(b'original')
        self.pair.step('link')
        self.a.unlink()
        with self.assertRaisesRegex(ValueError, 'Missing'):
            self.pair.step('sync')
        self.pair.step('detach')
        with self.assertRaisesRegex(ValueError, 'Not linked'):
            self.pair.step('sync')
        self.assertEqual(self.b.read_bytes(), b'original')

    def test_unsafe_name(self):
        with self.assertRaises(ValueError):
            hp.Pair(self.project, self.vault, '../other', self.project)


if __name__ == '__main__':
    unittest.main()
