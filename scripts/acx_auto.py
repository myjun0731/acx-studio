import sys, json, re, subprocess, tomllib, datetime, shutil, tempfile, filecmp
from pathlib import Path
root = Path.home()/'.codex'
cli = Path.home()/'AppData/Roaming/npm/codex.cmd'
if not cli.is_file():
    cli = shutil.which('codex') or cli
def run(*args):
    return json.loads(subprocess.check_output([str(cli),'plugin',*args,'--json'],timeout=240))
def version_key(value):
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+',value):
        raise ValueError('Invalid version')
    return tuple(map(int,value.split('.')))

def payload(folder):
    if folder.is_symlink() or folder.is_junction():
        raise RuntimeError('Unexpected link')
    files = set()
    for current, dirs, names in folder.walk(on_error=raise_walk_error):
        for name in dirs + names:
            path = current/name
            if path.is_symlink() or path.is_junction():
                raise RuntimeError('Unexpected link')
        for name in names:
            path = current/name
            if not path.is_file():
                raise RuntimeError('Unexpected file type')
            rel = path.relative_to(folder)
            if (path.parent.name == '__pycache__' and path.suffix == '.pyc') or (
                    len(rel.parts) == 2 and rel.parts[0] == '.in_use' and name.isdecimal()):
                continue
            files.add(rel.as_posix())
    return files

def raise_walk_error(error):
    raise error

def valid(source, dest, ctx=None):
    expected = payload(source)
    if not any(Path(f).name == 'SKILL.md' for f in expected):
        raise RuntimeError('Missing source skill')
    actual = payload(dest) if dest.is_dir() else set()
    filecmp.clear_cache()
    counts = dict(missing=len(expected-actual), extra=len(actual-expected),
                  modified=sum(not filecmp.cmp(source/f, dest/f, shallow=False)
                               for f in expected & actual))
    if ctx is not None:
        ctx['differences'] = counts
    return not any(counts.values())

history = Path.home()/'.local/acx-studio-auto.history.jsonl'

def locked(action):
    # A kernel lock is released if the scheduled process dies.
    history.parent.mkdir(parents=True, exist_ok=True)
    lock = history.with_suffix('.lock')
    if lock.is_symlink():
        raise RuntimeError('Invalid lock path')
    with lock.open('a+b') as stream:
        stream.seek(0)
        if sys.platform == 'win32':
            import msvcrt
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return action()


def record(host, name, before, target, after, outcome, backup=None, error=None, differences=None):
    event = dict(at=datetime.datetime.now(datetime.timezone.utc).isoformat(), host=host,
                 plugin=name, before=before, target=target, after=after, outcome=outcome,
                 backup=backup, error=error)
    if differences is not None:
        event['differences'] = differences
    if history.is_symlink():
        raise RuntimeError('Invalid history path')
    with history.open('a', encoding='utf8') as f:
        f.write(json.dumps(event, separators=(',', ':')) + '\n')

def observe_claude():
    registry = root.parent/'.claude/plugins/installed_plugins.json'
    if not registry.is_file():
        return
    prior = {}
    if history.exists():
        for line in history.read_text('utf8').splitlines():
            try:
                row=json.loads(line)
                if row.get('host')=='claude':
                    prior[row['plugin']]=row['after']
            except (ValueError, AttributeError, KeyError, TypeError):
                continue
    for ident, entries in json.loads(registry.read_bytes())['plugins'].items():
        if not re.fullmatch('[a-z0-9-]+@acx-studio',ident):
            continue
        name=ident.split('@')[0]
        for entry in entries:
            if entry.get('scope')!='user':
                continue
            current=entry.get('version')
            if current and prior.get(name)!=current:
                record('claude',name,prior.get(name),None,current,'observed')

def installed(folder):
    found=[p.name for p in folder.glob('*') if p.is_dir() and re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+',p.name)]
    return max(found,key=version_key,default=None)

def inventory():
    return {p.name:installed(p) for p in (root/'plugins/cache/acx-studio').glob('*')
            if re.fullmatch('[a-z0-9-]+',p.name) and p.is_dir() and not p.is_symlink() and not p.is_junction()}

def install(source, name, version, prior=None):
    folder=root/'plugins/cache/acx-studio'/name
    before=installed(folder) if prior is None else prior.get(name)
    ctx={'outcome':'failed','backup':None}
    try:
        changed=apply(source,name,version,ctx)
    except Exception as exc:
        record('codex',name,before,version,installed(folder),ctx['outcome'],ctx['backup'],type(exc).__name__,ctx.get('differences'))
        raise
    after=installed(folder)
    changed=int(bool(changed) or before!=after)
    record('codex',name,before,version,after,'updated' if changed else 'unchanged',ctx['backup'],differences=ctx.get('differences'))
    return changed

def apply(source, name, version, ctx):
    folder=root/'plugins/cache/acx-studio'/name
    dest=folder/version
    known=[version_key(p.name) for p in folder.glob('*') if p.is_dir() and re.fullmatch(r'\d+\.\d+\.\d+',p.name)]
    if known and max(known)>version_key(version):
        raise RuntimeError('Downgrade blocked: '+name)
    if folder.is_symlink() or folder.is_junction() or any(p.is_symlink() or p.is_junction() for p in folder.rglob('*')):
        raise RuntimeError('Unexpected cache link')
    if valid(source,dest,ctx):
        return 0
    backup=root/'acx-studio-backups'
    backup.mkdir(exist_ok=True)
    saved=Path(tempfile.mkdtemp(prefix=name+'-',dir=backup))
    ctx['backup']=saved.name
    if folder.exists():
        shutil.copytree(folder,saved/'previous')
    # Re-adding the same version may overlay existing files. Keep the original
    # outside the cache so a removed script cannot survive a successful repair.
    previous_version = installed(saved/'previous')
    if dest.exists():
        dest.rename(saved/'stale')
    try:
        run('add',name+'@acx-studio')
        if not valid(source,dest):
            raise RuntimeError('Verification failed: '+name)
    except Exception:
        ctx['outcome']='rollback-failed'
        if folder.exists():
            folder.rename(saved/'failed')
        if (saved/'previous').exists():
            (saved/'previous').rename(folder)
        if installed(folder) != previous_version:
            raise RuntimeError('Restored cache version mismatch')
        ctx['outcome']='cache-restored'
        raise
    return 1

class PartialUpdate(RuntimeError):
    pass

def active_version(name):
    for item in run('list','--marketplace','acx-studio')['installed']:
        if item['pluginId'] == name+'@acx-studio' and item['enabled']:
            return item.get('version')
    return None

def update():
    config = tomllib.loads((root/'config.toml').read_text('utf8'))
    market = config['marketplaces']['acx-studio']
    if (market['source_type'],market['source'],market.get('ref','main')) != ('git','https://github.com/myjun0731/acx-studio.git','main'):
        raise RuntimeError('Source changed')
    prior=inventory()
    run('marketplace','upgrade','acx-studio')
    plan = []
    for item in run('list','--marketplace','acx-studio')['installed']:
        name = item['name']
        if not item['enabled'] or not re.fullmatch('[a-z0-9-]+',name) or item['pluginId'] != name+'@acx-studio':
            continue
        manifest = Path('.codex-plugin/plugin.json')
        source = Path(item['source']['path'])
        if source not in [root/'.tmp/marketplaces/acx-studio'/part/name for part in ('plugins','codex')]:
            raise RuntimeError('Unexpected path')
        version = json.loads((source/manifest).read_bytes())['version']
        if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+',version):
            raise ValueError('Invalid version')
        plan.append((source,name,version))
    if not plan:
        raise RuntimeError('No enabled plugins')
    changed = 0
    for index, (source,name,version) in enumerate(plan):
        try:
            changed += install(source,name,version,prior)
        except Exception as exc:
            pending = plan[index+1:]
            for _,other,target in pending:
                record('codex',other,prior.get(other),target,
                       installed(root/'plugins/cache/acx-studio'/other),'not-run')
            cached = installed(root/'plugins/cache/acx-studio'/name)
            try:
                active = active_version(name)
                state = 'matched' if cached and active == cached else 'mismatch'
            except Exception:
                state = 'unavailable'
            raise PartialUpdate(f'plugin={name} completed={index} updated={changed} '
                                f'pending={len(pending)} cache={cached} active={state} '
                                f'error={type(exc).__name__}') from exc
    return f'OK checked={len(plan)} updated={changed}'
def main():
    status=history.parent/'acx-studio-auto.status'
    try:
        result=update()
        try:
            observe_claude()
        except (OSError, ValueError, KeyError, AttributeError, TypeError):
            result+=' claude=unavailable'
    except Exception as exc:
        status.write_text(str(datetime.datetime.now())+' FAILED '+(str(exc) if isinstance(exc, PartialUpdate) else type(exc).__name__))
        raise
    status.write_text(str(datetime.datetime.now())+' '+result)

def dispatch():
    if sys.argv[1:]==['--snapshot']:
        for name,version in inventory().items():
            if version:
                record('codex',name,version,None,version,'observed')
        observe_claude()
    elif sys.argv[1:]:
        raise SystemExit('usage: acx_auto.py [--snapshot]')
    else:
        main()

if __name__=='__main__':
    locked(dispatch)
