"""Offline release invariants. No writes to the checkout."""
import unittest
from unittest.mock import patch
import studio_release as release


class VersionTests(unittest.TestCase):
    def test_stable_only(self):
        for bad in ['2.0', '2.0.1-dev', 'v2.0.1', '02.0.1', '2.0.-1']:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                release.validate(bad)

    @patch.object(release, 'version', return_value='2.10.0')
    def test_no_reuse_or_downgrade(self, _):
        for bad in ['2.9.1', '2.10.0', '1.99.99']:
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, 'increase'):
                release.sync(bad)

    @patch.object(release, 'version', return_value='2.10.0')
    @patch.object(release.subprocess, 'run')
    def test_existing_tag(self, run, _):
        run.return_value.stdout = b'v3.0.0\n'
        with self.assertRaisesRegex(ValueError, 'tag'):
            release.sync('3.0.0')


if __name__ == '__main__':
    unittest.main()
