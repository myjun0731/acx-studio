"""Windows setup-command splitting: bare path backslashes stay literal, POSIX quoting still applies."""
import os

import pytest

from scripts import runner

BS = "\\"

CASES = [
    ("mkdir -p C:" + BS + "a" + BS + "b" + BS + "src", ["mkdir", "-p", "C:" + BS + "a" + BS + "b" + BS + "src"]),
    ('npm install --save="a b"', ["npm", "install", "--save=a b"]),
    ('git commit -m "say ' + BS + '"hi' + BS + '""', ["git", "commit", "-m", 'say "hi"']),
    ("git commit -m 'it''s'", ["git", "commit", "-m", "its"]),
    ('git commit -m "x y"', ["git", "commit", "-m", "x y"]),
    ("touch 'C:" + BS + "p q" + BS + "f.txt'", ["touch", "C:" + BS + "p q" + BS + "f.txt"]),
    ('echo "{' + BS + '"a' + BS + '": 1}"', ["echo", '{"a": 1}']),
    ("touch a" + BS + " b.txt", ["touch", "a b.txt"]),
    ('copy "C:' + BS + 'x y' + BS + 'z.txt" C:' + BS + "dst", ["copy", "C:" + BS + "x y" + BS + "z.txt", "C:" + BS + "dst"]),
    ("", []),
]


@pytest.mark.skipif(os.name != "nt", reason="Windows-only splitting rules")
@pytest.mark.parametrize("cmd,want", CASES)
def test_windows_split(cmd, want):
    assert runner._split_setup_command(cmd) == want


@pytest.mark.skipif(os.name == "nt", reason="POSIX path keeps shlex.split")
def test_posix_split_unchanged():
    assert runner._split_setup_command('git commit -m "x y"') == ["git", "commit", "-m", "x y"]
