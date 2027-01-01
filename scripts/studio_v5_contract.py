"""Check tracked names and modes, not content (which changes during development)."""
from pathlib import Path
import argparse, json, subprocess, zipfile

root = Path(__file__).resolve().parents[1]
base = '550b40f9767d3b1cf2ce599af0a48e8db76fa163'
def inventory(rev):
    entries = subprocess.check_output(['git','ls-tree','-rz',rev],cwd=root).decode().split('\0')
    return {name: meta.split()[0] for meta,name in (s.split('\t',1) for s in entries if s)}

parser = argparse.ArgumentParser()
parser.add_argument('--verify-base',action='store_true')
parser.add_argument('--zip',type=Path)
args = parser.parse_args()
expected = json.loads((root/'scripts/studio-v5-paths.json').read_text('utf8'))
if args.verify_base and expected != inventory(base):
    raise SystemExit('Manifest does not match '+base)
current = inventory('HEAD')
bad = [p for p,mode in expected.items() if current.get(p)!=mode]
if bad:
    raise SystemExit(f'Missing or changed mode: {bad}')
if args.zip:
    with zipfile.ZipFile(args.zip) as archive:
        missing = expected.keys()-set(archive.namelist())
        if missing or archive.testzip():
            raise SystemExit(f'Broken package or missing: {missing}')
print(len(expected),'v5 tracked names and modes retained')
