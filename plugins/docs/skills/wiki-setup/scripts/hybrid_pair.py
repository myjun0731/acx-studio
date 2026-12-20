"""Explicit document pairs on a locally mounted Obsidian vault."""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import time


def digest(data):
    return None if data is None else hashlib.sha256(data).hexdigest()


def snapshot(path):
    if path.resolve() != path or path.is_symlink():
        raise ValueError('Unsafe document path')
    if not path.exists():
        return None
    if not path.is_file() or path.stat().st_nlink != 1:
        raise ValueError('Expected a regular unlinked document')
    data = path.read_bytes()
    data.decode('utf-8')
    return data


def replace(path, before, after):
    """Publish a complete file, refusing already visible concurrent edits."""
    if after is None:
        if snapshot(path) != before:
            raise ValueError('Changed during rollback')
        path.unlink()
        return
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix='.acx-', suffix='.tmp')
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(after)
            stream.flush()
            os.fsync(stream.fileno())
        if snapshot(path) != before:
            raise ValueError('Concurrent edit')
        if before is None:
            if os.name == 'nt':
                # Windows rename never replaces an existing destination.
                os.rename(tmp, path)
            else:
                os.link(tmp, path)
        else:
            os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)


class Pair:
    def __init__(self, project, vault, name, state):
        if not re.fullmatch(r'[\w -]{1,100}', name) or name != name.strip():
            raise ValueError('Use a simple note name without extension')
        if project.is_relative_to(vault) or vault.is_relative_to(project):
            raise ValueError('Project and vault must be separate')
        self.paths = (project / 'docs' / (name + '.md'), vault / (name + '.md'))
        self.key = digest(os.fsencode(os.path.normcase(str(self.paths[0]))) + b'\0' +
                          os.fsencode(os.path.normcase(str(self.paths[1]))))
        self.state = state

    def step(self, action, data=None, stable=None):
        self.state.mkdir(mode=0o700, parents=True, exist_ok=True)
        db = sqlite3.connect(self.state / 'pairs.sqlite3', timeout=5)
        changed = []
        try:
            db.execute('CREATE TABLE IF NOT EXISTS pairs (id TEXT PRIMARY KEY, base TEXT NOT NULL)')
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT base FROM pairs WHERE id=?', (self.key,)).fetchone()
            if action == 'detach':
                db.execute('DELETE FROM pairs WHERE id=?', (self.key,))
                db.commit()
                return 'detached'
            current = tuple(snapshot(p) for p in self.paths)
            hashes = tuple(map(digest, current))
            if action == 'save':
                if (not row and current != (None, None)) or (row and hashes != (row[0], row[0])):
                    raise ValueError('Conflict: existing or modified document')
                self.paths[0].parent.mkdir(exist_ok=True)
                status = 'saved'
            elif action == 'link':
                if row or current[0] is None or current[0] != current[1]:
                    raise ValueError('Link requires two identical unpaired documents')
                data, status = current[0], 'linked'
            else:
                if not row:
                    raise ValueError('Not linked')
                if None in current:
                    raise ValueError('Missing document; deletion is not propagated')
                if hashes == (row[0], row[0]):
                    return 'unchanged'
                if current[0] != current[1] and row[0] not in hashes:
                    raise ValueError('Conflict: both documents changed')
                if stable is not None and hashes != stable:
                    return hashes
                source = 1 if hashes[0] == row[0] else 0
                data = current[source]
                status = 'matched' if current[0] == current[1] else ('to-project' if source else 'to-vault')
            for path, old in zip(self.paths, current):
                if old != data:
                    replace(path, old, data)
                    changed.append((path, old))
            if any(snapshot(p) != data for p in self.paths):
                raise ValueError('Concurrent edit during verification')
            db.execute('INSERT OR REPLACE INTO pairs VALUES (?, ?)', (self.key, digest(data)))
            db.commit()
            return status
        except Exception as exc:
            failed = []
            for path, old in reversed(changed):
                try:
                    replace(path, data, old)
                except (OSError, ValueError):
                    failed.append(path.name)
            if failed:
                raise ValueError('Rollback incomplete; inspect both copies: ' + str(exc)) from exc
            if changed:
                raise ValueError('Rolled back: ' + str(exc)) from exc
            raise
        finally:
            db.close()


def register(sub):
    parser = sub.add_parser('pair')
    parser.add_argument('operation', choices=['save', 'link', 'sync', 'watch', 'detach'])
    parser.add_argument('name')
    parser.add_argument('--interval', type=float, default=2.0)
    parser.add_argument('--cycles', type=int)


def run(project, vault, args, mode):
    if not vault:
        raise ValueError('Hybrid pairing requires a mounted wiki vault')
    pair = Pair(project, Path(vault), args.name, Path.home() / '.config/acx-studio/hybrid')
    if args.operation != 'detach' and mode() != 'hybrid':
        raise ValueError('Select Hybrid before pairing')
    data = None
    if args.operation == 'save':
        body = sys.stdin.buffer.read().decode('utf-8-sig').rstrip()
        if not body:
            raise ValueError('Empty document')
        data = f'# {args.name}\n\n{body}\n'.encode()
    try:
        if args.operation != 'watch':
            print(json.dumps({'result': pair.step(args.operation, data)}))
            return 0
        if not math.isfinite(args.interval) or args.interval < .2 or (args.cycles is not None and args.cycles < 1):
            raise ValueError('Invalid watch interval or cycle count')
        pending = ()
        busy = 0
        count = 0
        while args.cycles is None or count < args.cycles:
            if mode() != 'hybrid':
                raise ValueError('Hybrid mode disabled')
            try:
                status = pair.step('sync', stable=pending)
                busy = 0
            except PermissionError:
                # A Windows reader can briefly prevent replacing an open file.
                # Re-evaluate both hashes before any retry. Never retry conflicts.
                busy += 1
                if busy >= 5:
                    raise
                pending = ()
                time.sleep(args.interval)
                continue
            pending = status if isinstance(status, tuple) else ()
            if not pending and (not count or status != 'unchanged'):
                print(json.dumps({'result': status}), flush=True)
            count += 1
            if args.cycles is None or count < args.cycles:
                time.sleep(args.interval)
        return 0
    except sqlite3.Error as exc:
        raise ValueError(str(exc)) from exc
    except KeyboardInterrupt:
        return 130
