"""Version and package ACX Studio from the repository root."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import shutil
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / 'apps/studio'


def run(*args):
    subprocess.run(args, cwd=ROOT, check=True)


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)


def version():
    v = json.loads((APP/'package.json').read_text('utf8'))['version']
    validate(v)
    return v


def validate(v):
    if not re.fullmatch(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}', v):
        raise ValueError('Expected stable X.Y.Z')


def sync(new=None):
    old = version()
    if new is not None:
        validate(new)
    files = {}
    writer = ROOT/'plugins/runguard/hooks/rg_runs.py'
    data = writer.read_text('utf8')
    stamp = f'WRITER = "runguard {old}"'
    if data.count(stamp) != 1:
        raise ValueError('Runner writer version mismatch')
    files[writer] = data.replace(stamp, f'WRITER = "runguard {new or old}"')
    manifests = [*ROOT.glob('plugins/*/.claude-plugin/plugin.json'),
                 ROOT/'plugins/sdlc/runner/package.json', APP/'package.json',
                 APP/'package-lock.json', ROOT/'.claude-plugin/marketplace.json']
    for path in manifests:
        obj = json.loads(path.read_text('utf8'))
        if path.name == 'marketplace.json':
            obj = obj['metadata']
        targets = [obj]
        if path.name == 'package-lock.json':
            targets.append(obj['packages'][''])
        for item in targets:
            if item['version'] != old:
                raise ValueError(f'Version mismatch in {path}')
            item['version'] = new or old
        if path.name == 'marketplace.json':
            data = json.loads(path.read_text('utf8'))
            data['metadata'] = obj
            obj = data
        files[path] = json.dumps(obj, indent=2, ensure_ascii=False) + '\n'
    for name in ['README.md','apps/studio/README.md','plugins/sdlc/README.md',
                 'plugins/sdlc/skills/studio/studio.mjs']:
        path = ROOT/name
        text = path.read_text('utf8')
        if old not in text:
            raise ValueError(f'Missing version in {path}')
        files[path] = text.replace(old, new or old)
    if new:
        for path, text in files.items():
            path.write_text(text, encoding='utf8', newline='\n')
    for script in ['sync_runner', 'gen_codex']:
        run('node', f'scripts/{script}.cjs', *([] if new else ['--check']))


def pack(out):
    out = Path(out).resolve()
    if out.is_relative_to(ROOT):
        raise ValueError('Output must be outside repository')
    if git('status','--porcelain'):
        raise ValueError('Commit changes before packaging')
    sync()
    head = git('rev-parse','HEAD').decode().strip()
    run(shutil.which('npm') or 'npm','--prefix',str(APP),'run','build')
    out.mkdir(parents=True,exist_ok=True)
    dest = out/f'ACX-Studio-{version()}.zip'
    source = git('archive','--format=zip',head)
    if git('status','--porcelain') or git('rev-parse','HEAD').decode().strip()!=head:
        raise ValueError('Source changed during build')
    with zipfile.ZipFile(io.BytesIO(source)) as src, zipfile.ZipFile(dest,'x',zipfile.ZIP_DEFLATED) as z:
        def add(name, data):
            info = zipfile.ZipInfo(name)
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, data)
        for name in src.namelist():
            if not name.endswith('/'):
                add(name,src.read(name))
        add('Start-Demo.cmd',b'@echo off\r\ncd /d "%~dp0"\r\nnode apps/studio/src/server.ts --demo\r\npause\r\n')
        add('START-HERE.md',src.read('apps/studio/README.md'))
        add('REVISION.txt',(head+'\n').encode())
        for dep in ['react','react-dom','scheduler']:
            add(f'licenses/{dep}.txt',(APP/'node_modules'/dep/'LICENSE').read_bytes())
        for p in sorted((APP/'dist').rglob('*')):
            if p.is_file():
                add(p.relative_to(ROOT).as_posix(),p.read_bytes())
    with zipfile.ZipFile(dest) as z:
        if z.testzip() or not z.read('apps/studio/dist/index.html'):
            raise ValueError('Invalid Studio archive')
    digest = hashlib.sha256(dest.read_bytes()).hexdigest()
    dest.with_suffix('.zip.sha256').write_text(f'{digest}  {dest.name}\n',encoding='ascii',newline='\n')
    print(head, dest, digest)


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    sub = cli.add_subparsers(dest='action',required=True)
    sub.add_parser('check')
    sub.add_parser('set').add_argument('version')
    sub.add_parser('pack').add_argument('directory')
    args = cli.parse_args()
    if args.action == 'pack':
        pack(args.directory)
    else:
        sync(getattr(args,'version',None))
