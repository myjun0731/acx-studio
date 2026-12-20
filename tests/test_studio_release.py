import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import release
import studio_release


class StudioReleaseTests(unittest.TestCase):
    def test_marketplace_only(self):
        with tempfile.TemporaryDirectory() as d, patch.object(release, "ROOT", Path(d)):
            p = Path(d)/".claude-plugin/marketplace.json"
            p.parent.mkdir()
            obj = {"metadata": {"nested": {"version":"3"}}, "plugins":[{"version":"4"}]}
            p.write_text(json.dumps(obj), encoding="utf8")
            with self.assertRaises(SystemExit):
                release.set_marketplace_version("1.2.3")
            self.assertEqual(json.loads(p.read_text("utf8")), obj)
            obj["metadata"]["version"] = "1.2.2"
            p.write_text(json.dumps(obj), encoding="utf8")
            release.set_marketplace_version("1.2.3")
            obj["metadata"]["version"] = "1.2.3"
            self.assertEqual(json.loads(p.read_text("utf8")), obj)

    def test_version_contract(self):
        for invalid in ["", "1", "01.1.2", "1.0.0/../", "1.2.3-rc.1"]:
            with self.assertRaises(ValueError):
                studio_release.validate(invalid)
        with patch.object(studio_release, "run"):
            studio_release.sync()
