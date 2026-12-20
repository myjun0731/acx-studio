"""Project document routing. No network, credentials or external dependencies."""
import argparse
import json
import os
from pathlib import Path
import re
import sys

MODES = ('auto', 'local', 'wiki', 'hybrid')


def safe(root, name):
    path = root / name
    if path.is_symlink() or getattr(path, 'is_junction', lambda: False)() or path.resolve() != path:
        raise ValueError(f'Unsafe path: {name}')
    return path


def vault():
    value = os.getenv('ACX_WIKI_DIR')
    if not value:
        config = Path.home() / '.config/act/wiki.json'
        value = json.loads(config.read_text(encoding='utf-8-sig')).get('vault') if config.is_file() else None
    path = Path(value or '~/wiki').expanduser()
    if path.is_absolute() and all((path / f).is_file() for f in ('CLAUDE.md', 'meta/index.md')):
        return str(path.resolve())


def route(root, mode, mcp):
    sources = []
    if mode != 'local':
        if mcp:
            sources.append({'kind': 'obsidian'})
        else:
            try:
                folder = vault()
            except (OSError, ValueError, TypeError, AttributeError):
                folder = None
            if folder:
                sources.append({'kind': 'vault', 'path': folder})
    if mode != 'wiki' and (mode == 'hybrid' or not sources):
        folder = safe(root, 'docs')
        if folder.exists() and not folder.is_dir():
            raise ValueError('docs is not a directory')
        sources.insert(0, {'kind': 'local', 'path': str(folder)})
    return dict(mode=mode, sources=sources, write=sources[0]['kind'] if sources else None,
                degraded=mode in ('wiki', 'hybrid') and len(sources) < (2 if mode == 'hybrid' else 1))


def notes(folder):
    for path in sorted(folder.rglob('*.md')):
        if path.resolve() == path and path.is_file() and '.git' not in path.parts:
            yield path, path.read_text(encoding='utf-8-sig')


def local(folder, args):
    if args.action == 'add':
        if not re.fullmatch(r'[\w -]{1,100}', args.name) or not args.name.strip():
            raise ValueError('Use a simple note name without extension')
        path = safe(folder, args.name + '.md')
        body = sys.stdin.buffer.read().decode('utf-8-sig')
        if not body.strip():
            raise ValueError('Empty input')
        folder.mkdir(exist_ok=True)
        with path.open('x', encoding='utf-8') as out:
            out.write(f'# {args.name}\n\n{body.rstrip()}\n')
        return path.name
    result = []
    for path, body in notes(folder):
        for number, line in enumerate(body.splitlines(), 1):
            if args.action == 'search':
                if args.query.casefold() in line.casefold():
                    result.append([path.relative_to(folder).as_posix(), number, line])
            else:
                for target in re.findall(r'\]\(([^)#]+\.md)(?:#[^)]*)?\)', line):
                    if re.match(r'\w+:|//', target):
                        continue
                    dest = (path.parent / target).resolve()
                    if not dest.is_relative_to(folder.parent) or not dest.is_file():
                        result.append([path.relative_to(folder).as_posix(), number, target])
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--project', type=Path, default=Path.cwd())
    parser.add_argument('--mode', choices=MODES)
    parser.add_argument('--mcp-ready', action='store_true', help='Only after successful host probe')
    sub = parser.add_subparsers(dest='action', required=True)
    for name in ('status', 'init', 'check'):
        sub.add_parser(name)
    sub.add_parser('set').add_argument('choice', choices=MODES)
    sub.add_parser('add').add_argument('name')
    sub.add_parser('search').add_argument('query')
    import hybrid_pair
    hybrid_pair.register(sub)
    args = parser.parse_args()
    root = args.project.resolve(strict=True)
    cfg = safe(root, '.acx-docs-mode')
    def selected():
        return args.mode or os.getenv('ACX_DOCS_MODE') or (cfg.read_text().strip() if cfg.exists() else 'auto')

    if args.action == 'pair':
        return hybrid_pair.run(root, vault(), args, selected)
    if args.action == 'set':
        if cfg.exists() and cfg.read_text().strip() not in MODES:
            raise ValueError('Refusing to overwrite unknown config')
        cfg.write_text(args.choice + '\n', encoding='ascii')
        mode = args.choice
    else:
        mode = selected()
    if mode not in MODES:
        raise ValueError('Invalid document mode')
    info = route(root, mode, args.mcp_ready)
    if not info['sources']:
        info['error'] = 'Wiki unavailable. Connect with wiki-setup or explicitly select local.'
    elif args.action not in ('status', 'set'):
        if info['write'] != 'local':
            info['error'] = 'Use the host wiki skill with the selected backend'
        elif args.action == 'init':
            safe(root, 'docs').mkdir(exist_ok=True)
        else:
            info['result'] = local(safe(root, 'docs'), args)
    print(json.dumps(info, ensure_ascii=False))
    return 2 if 'error' in info else int(args.action == 'check' and bool(info.get('result')))


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError, OSError) as error:
        print(json.dumps({'error': str(error)}))
        sys.exit(2)
