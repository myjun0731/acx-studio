#!/usr/bin/env python
"""core:setup: merge settings that a plugin cannot ship into the Claude config folder
(CLAUDE_CONFIG_DIR, otherwise ~/.claude).

The default is a preview (nothing is written). Pass --apply to actually write.

What it does
  1. Merges env and permissions.allow from settings/base.json into <config folder>/settings.json (no overwrite:
     an env key the user already set to another value keeps that value and is only reported)
  2. Removes the exact rules listed in base.json retiredAllow (rules an earlier setup added and base.json no
     longer ships) from permissions.allow, only when present and only when managed/core/applied.json
     ("allowAdded") shows that setup added them; a rule with no such record may be the user's own and is only
     reported. A rule base.json or a payload still ships is kept.
     Each removal happens once: it is recorded in managed/core/applied.json ("retired"), so a rule re-added later stays
  3. Copies the status line script to a fixed path (<config folder>/managed/core/) and points statusLine there
     with the Python 3 command found on PATH in the hook launcher's order (python3, python, py -3; on Windows a
     WindowsApps Store stub is passed over, and a real Store install is used only when nothing else exists)
     - Leaves statusLine alone when the user already uses another one (--force-statusline replaces it)
  4. Copies rules-payload/ of plugins installed from the same marketplace to <config folder>/rules/<plugin>/
     Only files setup wrote (recorded in applied.json "rules") are replaced or removed. Other files in that folder
     are left alone; a file at a payload path that setup did not write is backed up (<file>.bak-core-<timestamp>)
     before it is replaced
     and merges settings-payload/*.json into settings.json (dicts recursively, lists as a union)
  5. Turns on auto-update when this marketplace is git-based (extraKnownMarketplaces.<name>.autoUpdate)
  6. Backs up settings.json to settings.json.bak-core-<timestamp> before changing it

Usage
  python setup.py            # preview
  python setup.py --apply    # apply
  Options: --force-statusline, --home <path> (home directory for tests)
"""
import argparse, json, os, shutil, sys, time
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

PLUGIN_ROOT = Path(__file__).resolve().parents[2]          # .../core
STATUS_MARK = "managed/core/statusline.py"


def fail(msg):
    """Stop before writing: report the cause in one line and exit (nothing is changed)."""
    print(f"[core:setup] {msg} — 아무것도 바꾸지 않았습니다.", file=sys.stderr)
    sys.exit(1)


def read_settings_text(p):
    """Decode a settings file: UTF-16 when it starts with a UTF-16 BOM, otherwise UTF-8 with an optional BOM."""
    raw = Path(p).read_bytes()
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16")
    return raw.decode("utf-8-sig")


def load_json(p, default):
    """Read a JSON file; default when missing. Explain and exit when it is broken or its kind (object/array) differs from default."""
    try:
        data = json.loads(read_settings_text(p))
    except FileNotFoundError:
        return default
    except (json.JSONDecodeError, UnicodeDecodeError) as e:
        fail(f"{Path(p).as_posix()} 가 올바른 JSON 이 아닙니다 ({e}). 고치거나 백업에서 되돌린 뒤 다시 실행하세요")
    except OSError as e:
        fail(f"{Path(p).as_posix()} 를 읽을 수 없습니다 ({e})")
    if isinstance(default, dict) and not isinstance(data, dict):
        fail(f"{Path(p).as_posix()} 의 최상위가 JSON 객체({{...}})가 아닙니다 ({type(data).__name__}). 고치거나 백업에서 되돌린 뒤 다시 실행하세요")
    return data


def child(obj, key, kind, where):
    """Return obj[key] as kind (dict/list), creating it when missing or null. Exit without overwriting when it has another type."""
    v = obj.get(key)
    if v is None:
        v = obj[key] = kind()
    elif not isinstance(v, kind):
        fail(f"{where}.{key} 가 {'객체' if kind is dict else '배열'}가 아닙니다 ({type(v).__name__}). 직접 고친 뒤 다시 실행하세요")
    return v


def write_target(p):
    """Path of the file to actually write. For a symlink, return the file it points to (following every level).
    os.replace would turn the link itself into a regular file, so writing to the target keeps the link (for
    example into a dotfiles repository) intact."""
    return Path(os.path.realpath(p))


def write_atomic(p, text):
    """Write to a temporary file and swap it in with os.replace, so an interruption never leaves a half-written original.
    When p is a symlink, the link target is swapped (the temporary file is created next to the target). The link stays."""
    p = write_target(p)
    tmp = p.with_name(p.name + ".tmp")
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, p)
    finally:
        if tmp.exists():
            tmp.unlink()


def same_path(a, b):
    try:
        return Path(a).resolve() == Path(b).resolve()
    except Exception:
        return False


def find_marketplace(plugins_dir):
    """Find this core's '<plugin>@<marketplace>' key in installed_plugins.json."""
    reg = load_json(plugins_dir / "installed_plugins.json", {}).get("plugins", {})
    for key, entries in reg.items():
        for e in entries or []:
            if same_path(e.get("installPath", ""), PLUGIN_ROOT):
                return key.split("@", 1)[1], reg
    # A directory marketplace records a cache path but is actually loaded from its source folder,
    # so look again by which marketplace location contains this core.
    known = load_json(plugins_dir / "known_marketplaces.json", {})
    me = PLUGIN_ROOT.resolve()
    for name, info in known.items():
        loc = info.get("installLocation") or (info.get("source") or {}).get("path")
        if loc and f"{PLUGIN_ROOT.name}@{name}" in reg:
            try:
                me.relative_to(Path(loc).resolve())
                return name, reg
            except ValueError:
                pass
    return None, reg


PLUGINS_DIR = None  # set in main()


def plugin_dir(name, mkt, entry, core_mkt):
    """Actual folder of an installed plugin. A directory marketplace records a cache path but loads from its source folder."""
    if mkt == core_mkt and (PLUGIN_ROOT.parent / name).is_dir():
        return PLUGIN_ROOT.parent / name
    info = load_json(PLUGINS_DIR / "known_marketplaces.json", {}).get(mkt) or {}
    loc = info.get("installLocation") or (info.get("source") or {}).get("path")
    if loc:
        m = load_json(Path(loc) / ".claude-plugin" / "marketplace.json", {})
        for e in m.get("plugins", []):
            src = e.get("source")
            if e.get("name") == name and isinstance(src, str) and (Path(loc) / src).is_dir():
                return (Path(loc) / src).resolve()
    return Path(entry.get("installPath", ""))


def payload_sources(marketplace, reg, kind="rules-payload", trusted=()):
    """List of (plugin name, <kind> folder path). kind: rules-payload | settings-payload

    Only core's own marketplace and the marketplaces listed in base.json payloadMarketplaces are considered.
    A settings fragment can change even the permission allowlist, so no arbitrary marketplace is trusted.
    Only plugins installed at user scope (scope=user) are included."""
    out = []
    if marketplace:
        allowed = {marketplace, *trusted}
        for key, entries in reg.items():
            name, _, mkt = key.partition("@")
            if mkt not in allowed:
                continue
            users = [e for e in entries or [] if e.get("scope") == "user"]
            if not users:
                continue
            p = plugin_dir(name, mkt, users[-1], marketplace) / kind
            if p.is_dir():
                out.append((name if mkt == marketplace else f"{name}@{mkt}", p))
    else:  # no install record (a local test started with --plugin-dir): look at sibling folders
        for d in sorted(PLUGIN_ROOT.parent.iterdir()):
            if (d / kind).is_dir():
                out.append((d.name, d / kind))
    return out


def rules_sources(marketplace, reg, trusted=()):
    return payload_sources(marketplace, reg, "rules-payload", trusted)


def deep_merge(dst, src, path, log):
    """Merge src into dst: dicts recursively, lists as an order-preserving union, other values overwritten only when they differ."""
    for k, v in src.items():
        if k.startswith("_"):
            continue  # descriptive keys such as _comment
        here = f"{path}.{k}" if path else k
        if isinstance(v, dict):
            if not isinstance(dst.get(k), dict):
                dst[k] = {}
            deep_merge(dst[k], v, here, log)
        elif isinstance(v, list):
            cur = dst.setdefault(k, [])
            if not isinstance(cur, list):
                dst[k] = cur = []
            added = [x for x in v if x not in cur]
            if added:
                cur.extend(added)
                log.append(f"{here} 에 {len(added)}개 추가")
        elif dst.get(k) != v:
            log.append(f"{here} = {v!r} (이전: {dst.get(k)!r})")
            dst[k] = v


def _is_windowsapps(path):
    return any(part.lower() == "windowsapps" for part in Path(path).parts)


def _runs_python3(path):
    """True when <path> --version reports Python 3 (a real Store install does; the Store stub, which opens the Store
    or prints an install hint, does not)."""
    import subprocess
    try:
        p = subprocess.run([path, "--version"], stdin=subprocess.DEVNULL, capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=10)
    except (OSError, ValueError, subprocess.SubprocessError):
        return False
    return p.returncode == 0 and (p.stdout + p.stderr).lstrip().startswith("Python 3")


def statusline_python(which=shutil.which, path=None, probe=_runs_python3, windows=None):
    """(command, found) of the interpreter the status line runs with. Claude Code runs statusLine.command as a shell
    command and the command is fixed in settings.json here, so it is chosen once, the way hooks/run-py.sh chooses at
    every call: python3, then python, then py -3, walking the whole PATH. On Windows a python3/python under a
    WindowsApps folder (where the Microsoft Store stub lives) is passed over for a later PATH entry; only when no other
    candidate exists is such an entry used, and then only if "--version" reports Python 3 (a real Store install).
    The bare name is written when it is what PATH finds first; when a stub comes first on PATH the full path of the
    real interpreter is written instead, since the bare name would start the stub. found is False when no candidate
    runs: the platform's usual name is written (python on Windows, python3 elsewhere) with a note."""
    win = (os.name == "nt") if windows is None else windows
    dirs = (os.environ.get("PATH", "") if path is None else path).split(os.pathsep)

    def walk(exe):
        """(first hit on PATH, first hit outside WindowsApps or None, first WindowsApps hit or None)."""
        first = real = store = None
        for d in dirs:
            hit = which(exe, path=d or ".")
            if not hit:
                continue
            first = first or hit
            if win and _is_windowsapps(hit):
                store = store or hit
            else:
                real = hit
                break
        return first, real, store

    def as_cmd(exe, first, hit):
        if first and os.path.normcase(os.path.abspath(first)) == os.path.normcase(os.path.abspath(hit)):
            return exe
        return '"' + Path(hit).as_posix() + '"'

    stores = []
    for exe in ("python3", "python"):
        first, real, store = walk(exe)
        if real:
            return as_cmd(exe, first, real), True
        if store:
            stores.append((exe, first, store))
    if any(which("py", path=d or ".") for d in dirs):    # the py launcher is taken as found, as run-py.sh does
        return "py -3", True
    for exe, first, store in stores:            # last resort: a WindowsApps alias that really runs (a Store install)
        if probe(store):
            return as_cmd(exe, first, store), True
    return ("python" if win else "python3"), False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--force-statusline", action="store_true")
    ap.add_argument("--home", default=None, help="이 폴더의 .claude 를 대상으로 (테스트용). 생략하면 CLAUDE_CONFIG_DIR, 그것도 없으면 ~/.claude")
    a = ap.parse_args()

    global PLUGINS_DIR
    # Write to the config folder Claude actually reads: with CLAUDE_CONFIG_DIR set, writing to ~/.claude has no effect
    if a.home:
        claude = Path(a.home) / ".claude"
    elif os.environ.get("CLAUDE_CONFIG_DIR"):
        claude = Path(os.environ["CLAUDE_CONFIG_DIR"]).expanduser()
    else:
        claude = Path.home() / ".claude"

    def shown(path):
        """Show the real path in the log: short inside the default folder (~/.claude), the full path otherwise (CLAUDE_CONFIG_DIR and so on)."""
        try:
            rel = Path(path).relative_to(Path.home() / ".claude").as_posix()
            return "~/.claude" if rel == "." else "~/.claude/" + rel
        except ValueError:
            return Path(path).as_posix()
    plugins_dir = claude / "plugins"
    PLUGINS_DIR = plugins_dir
    settings_p = claude / "settings.json"
    managed = claude / "managed" / "core"
    base = load_json(PLUGIN_ROOT / "settings" / "base.json", {})
    version = load_json(PLUGIN_ROOT / ".claude-plugin" / "plugin.json", {}).get("version", "?")

    cur = load_json(settings_p, {})
    new = json.loads(json.dumps(cur))
    log = []      # actual changes
    notes = []    # notices only (not changes)

    # 1) env: add a missing key only. A value the user set (for example an opt-out "0") is kept and only reported.
    env = child(new, "env", dict, "settings.json")
    for k, v in (base.get("env") or {}).items():
        if k not in env:
            log.append(f"env.{k} = {v!r} 추가")
            env[k] = v
        elif env[k] != v:
            notes.append(f"env.{k}: 사용자 값 {env[k]!r} 그대로 둠 (배포 기본값 {v!r}). 기본값을 쓰려면 직접 바꾸세요")
    if not env:
        new.pop("env")

    # 2) permissions.allow (union, existing order kept)
    want = (base.get("permissions") or {}).get("allow") or []
    perms = child(new, "permissions", dict, "settings.json")
    allow = child(perms, "allow", list, "settings.json.permissions")
    added = [x for x in want if x not in allow]
    allow.extend(added)
    allow_added_now = list(added)
    if added:
        log.append(f"permissions.allow 에 {len(added)}개 추가 (기존 {len(allow) - len(added)}개 유지)")

    # 3) statusLine
    sl_target = managed / "statusline.py"
    sl_py, sl_found = statusline_python()
    sl_cmd = f'{sl_py} "{sl_target.as_posix()}"'
    sl_cur = new.get("statusLine")
    if sl_cur is not None and not isinstance(sl_cur, dict):
        fail(f"settings.json.statusLine 이 객체가 아닙니다 ({type(sl_cur).__name__}). 직접 고친 뒤 다시 실행하세요")
    existing = (sl_cur or {}).get("command") or ""
    if not isinstance(existing, str):
        fail(f"settings.json.statusLine.command 가 문자열이 아닙니다 ({type(existing).__name__}). 직접 고친 뒤 다시 실행하세요")
    sl_ok = not existing or STATUS_MARK in existing.replace("\\", "/") or a.force_statusline
    if base.get("statusLine", {}).get("managed"):
        if sl_ok:
            if existing != sl_cmd:
                log.append(f"statusLine → {sl_cmd}")
            new["statusLine"] = {"type": "command", "command": sl_cmd,
                                 "padding": base["statusLine"].get("padding", 0)}
            if not sl_found:
                notes.append(f"statusLine: PATH 에서 Python 3 을 찾지 못해 '{sl_py}' 로 둡니다. 설치한 뒤 setup 을 다시 실행하세요")
        else:
            notes.append(f"statusLine: 이미 다른 상태줄을 쓰는 중이라 그대로 둠 ({existing}). 바꾸려면 --force-statusline")

    # 4) auto-update
    marketplace, reg = find_marketplace(plugins_dir)
    known = load_json(plugins_dir / "known_marketplaces.json", {})
    src = (known.get(marketplace) or {}).get("source") if marketplace else None
    if src and src.get("source") in ("github", "git", "url"):
        ekm = child(new, "extraKnownMarketplaces", dict, "settings.json")
        if ekm.get(marketplace) is None:
            ekm[marketplace] = {"source": src}
        ent = child(ekm, marketplace, dict, "settings.json.extraKnownMarketplaces")
        if ent.get("autoUpdate") is not True:
            ent["autoUpdate"] = True
            log.append(f"마켓플레이스 '{marketplace}' 자동 업데이트 켬")
    elif marketplace:
        notes.append(f"마켓플레이스 '{marketplace}' 는 로컬 폴더 방식이라 자동 업데이트 설정 생략")
    else:
        notes.append("이 core 의 설치 기록을 못 찾음(로컬 테스트로 보임) → 자동 업데이트 설정 생략")

    # 5) rules
    # Trusted marketplaces: base.json (public default, empty) + per-PC env var CORE_PAYLOAD_MARKETPLACES (comma-separated)
    env_trusted = [s.strip() for s in os.environ.get("CORE_PAYLOAD_MARKETPLACES", "").split(",") if s.strip()]
    trusted = tuple(dict.fromkeys(list(base.get("payloadMarketplaces") or []) + env_trusted))
    rules = rules_sources(marketplace, reg, trusted)
    # Ownership: applied.json "rules" lists, per plugin, the files setup wrote. Only those are replaced or removed;
    # any other file under rules/<plugin>/ belongs to the user and is never deleted (the folder is not wiped).
    applied = load_json(managed / "applied.json", {})
    prev_rules = applied.get("rules") if isinstance(applied.get("rules"), dict) else {}
    rules_record = {k: v for k, v in prev_rules.items() if isinstance(v, list)}
    rules_todo = []   # (name, src folder, dst folder, files to write, files to delete, unrecorded files to back up)
    for name, p in rules:
        files = {f.relative_to(p).as_posix(): f.read_bytes()
                 for f in p.rglob("*.md") if f.name.lower() != "readme.md"}
        dst = claude / "rules" / name
        owned = {x for x in rules_record.get(name, []) if isinstance(x, str)}
        legacy = "rules" not in applied and applied.get("version")
        if legacy:
            # Recorded by a setup older than the ownership record: it copied the whole payload, so a file at a
            # payload path is its own copy. Files at other paths are still treated as the user's (a file an older
            # payload shipped and this one dropped cannot be told apart from the user's: it is reported below).
            owned |= set(files)
        write, backup_first = [], []
        for rel, data in sorted(files.items()):
            t = dst / rel
            if not t.is_file():
                write.append(rel)
            elif t.read_bytes() != data:
                write.append(rel)
                if rel not in owned:
                    backup_first.append(rel)
        delete = sorted(rel for rel in owned - set(files) if (dst / rel).is_file())
        rules_record[name] = sorted(files)
        if write or delete:
            rules_todo.append((name, p, dst, write, delete, backup_first))
            extra = f"쓰기 {len(write)}" + (f"·삭제 {len(delete)}" if delete else "") \
                + (f"·백업 후 교체 {len(backup_first)}" if backup_first else "")
            log.append(f"rules: {name} → {shown(dst)}/ ({len(files)}개 파일, {extra})")
            for rel in delete:
                log.append(f"  rules: 예전 setup 이 넣은 {shown(dst / rel)} 삭제 (더 이상 배포하지 않음)")
            for rel in backup_first:
                log.append(f"  rules: setup 이 넣지 않은 {shown(dst / rel)} 를 .bak-core-<시각> 으로 백업한 뒤 교체")
        # Reported on every run, not only when something is written: a file left there keeps loading as a rule.
        if dst.is_dir():
            others = sorted(f.relative_to(dst).as_posix() for f in dst.rglob("*") if f.is_file()
                            and f.relative_to(dst).as_posix() not in files and f.relative_to(dst).as_posix() not in owned
                            and ".bak-core-" not in f.name)
            if others:
                shown_names = ", ".join(others[:5]) + (f" 외 {len(others) - 5}개" if len(others) > 5 else "")
                hint = (" 예전 setup 이 넣었다가 지금은 배포하지 않는 파일일 수 있습니다. 직접 둔 것이 아니면 지우세요"
                        if legacy else " 직접 둔 것이 아니면 지우세요")
                notes.append(f"rules: {shown(dst)}/ 에 setup 이 관리하지 않는 파일 {len(others)}개({shown_names})는 "
                             f"그대로 둡니다(.md 는 규칙으로 계속 로드됨).{hint}")
    # The rule sources left dev-toolkit in 3.0.0 (common -> security, java -> lang-toolkit). A rules/dev-toolkit/
    # folder an earlier setup copied loads the same rules twice: report it, never delete it (AC-033-1).
    old_rules = claude / "rules" / "dev-toolkit"
    if old_rules.is_dir() and "dev-toolkit" not in {n for n, _ in rules}:
        notes.append(f"rules: 예전 설치가 남긴 {shown(old_rules)}/ 가 있습니다. 같은 규칙이 security·lang-toolkit 쪽과 "
                     "두 번 실리니, rules/security/·rules/lang-toolkit/ 가 생긴 것을 확인한 뒤 그 폴더를 지우세요")

    # 6) settings-payload: merge settings fragments shipped by plugins of the same marketplace
    payload_allow = set()
    for name, p in payload_sources(marketplace, reg, "settings-payload", trusted):
        for f in sorted(p.glob("*.json")):
            frag = load_json(f, {})
            sub = []
            deep_merge(new, frag, "", sub)
            log.extend(f"[{name}/{f.name}] {s}" for s in sub)
            pa = ((frag.get("permissions") or {}).get("allow") if isinstance(frag.get("permissions"), dict) else None) or []
            payload_allow.update(x for x in pa if isinstance(x, str))

    # 7) retiredAllow: rules an earlier setup added to permissions.allow and base.json no longer ships.
    # Remove only those exact entries, only when present, and only when applied.json "allowAdded" shows setup added
    # them: an identical rule with no such record may be the user's own, so it is only reported.
    # One-shot: a rule removed once is recorded in managed/core/applied.json "retired" and never removed again,
    # so a rule the user re-adds afterwards stays.
    # A rule base.json or a trusted settings-payload still ships is kept. Runs after 6) so a payload cannot re-add it every run.
    done = [x for x in (applied.get("retired") or []) if isinstance(x, str)] if isinstance(applied.get("retired"), list) else []
    prev_added = [x for x in applied.get("allowAdded") or [] if isinstance(x, str)] \
        if isinstance(applied.get("allowAdded"), list) else []
    retired = [x for x in (base.get("retiredAllow") or [])
               if isinstance(x, str) and x not in want and x not in payload_allow and x not in done]
    allow = child(child(new, "permissions", dict, "settings.json"), "allow", list, "settings.json.permissions")
    present = [x for x in retired if x in allow]
    gone = [x for x in present if x in prev_added]
    if gone:
        allow[:] = [x for x in allow if x not in gone]
        log.append(f"permissions.allow 에서 더 이상 배포하지 않는 규칙 {len(gone)}개 제거: {', '.join(gone)}")
    kept = [x for x in present if x not in gone]
    if kept:
        notes.append(f"permissions.allow 의 {', '.join(kept)}: 더 이상 배포하지 않는 규칙이지만 setup 이 넣었다는 기록이 없어 "
                     "그대로 둠. 직접 넣은 것이 아니면 직접 지우세요")
    allow_added = [x for x in prev_added + allow_added_now if x not in gone]
    allow_added = list(dict.fromkeys(allow_added))

    sl_src = PLUGIN_ROOT / "scripts" / "statusline.py"
    sl_stale = not sl_target.exists() or sl_target.read_bytes() != sl_src.read_bytes()
    record = {"version": version}
    if done or gone:
        record["retired"] = done + [x for x in gone if x not in done]
    if allow_added:
        record["allowAdded"] = allow_added
    if rules_record:
        record["rules"] = rules_record
    applied_stale = applied != record

    settings_changed = new != cur
    if not log and not sl_stale and not applied_stale:
        print(f"[core:setup v{version}] 이미 모두 적용돼 있습니다.")
        for line in notes:
            print("  · " + line)
        return
    print(f"[core:setup v{version}] {'적용' if a.apply else '미리보기 (아직 아무것도 바꾸지 않음)'} — 대상: {shown(claude)}")
    for line in log:
        print("  - " + line)
    if sl_stale:
        print(f"  - 상태줄 스크립트를 {shown(managed)}/ 에 복사")
    if applied_stale and not log and not sl_stale:
        print(f"  - 적용 기록 {shown(managed)}/applied.json 갱신")
    for line in notes:
        print("  · " + line)
    if not a.apply:
        print("\n적용하려면 --apply 를 붙여 다시 실행하세요.")
        return

    bak = None
    try:
        managed.mkdir(parents=True, exist_ok=True)
        shutil.copy2(PLUGIN_ROOT / "scripts" / "statusline.py", sl_target)
        stamp_r = time.strftime('%Y%m%d-%H%M%S')
        for name, p, dst, write, delete, backup_first in rules_todo:
            for rel in backup_first:     # a file setup did not write: keep a copy before replacing it
                t = dst / rel
                b = t.with_name(f"{t.name}.bak-core-{stamp_r}")
                n = 1
                while b.exists():
                    b = t.with_name(f"{t.name}.bak-core-{stamp_r}-{n}")
                    n += 1
                shutil.copy2(t, b)
                print(f"\n백업: {b}")
            for rel in write:
                t = dst / rel
                t.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(p / rel, t)
            for rel in delete:           # only files an earlier setup wrote (applied.json "rules")
                (dst / rel).unlink()
        if settings_changed:
            if settings_p.exists():
                stamp = time.strftime('%Y%m%d-%H%M%S')
                bak = settings_p.with_name(f"settings.json.bak-core-{stamp}")
                n = 1
                while bak.exists():  # a rerun within the same second does not overwrite the earlier backup
                    bak = settings_p.with_name(f"settings.json.bak-core-{stamp}-{n}")
                    n += 1
                shutil.copy2(settings_p, bak)
                print(f"\n백업: {bak}")
            settings_p.parent.mkdir(parents=True, exist_ok=True)
            write_atomic(settings_p, json.dumps(new, ensure_ascii=False, indent=2) + "\n")
        write_atomic(managed / "applied.json", json.dumps(record, ensure_ascii=False) + "\n")
    except OSError as e:
        print(f"\n[core:setup] 적용 중 실패: {e}", file=sys.stderr)
        print("  settings.json 은 통째로 바꿔 끼우는 방식이라 반쯤 쓰인 채로 남지 않습니다(바뀌었거나, 그대로이거나).", file=sys.stderr)
        if bak:
            print(f"  되돌리려면 백업을 쓰세요: {bak}", file=sys.stderr)
        print("  원인(권한·잠금·디스크 등)을 고친 뒤 --apply 를 다시 실행하세요. 다시 실행해도 안전합니다.", file=sys.stderr)
        sys.exit(1)
    print("완료. 새 세션부터 반영됩니다 (실행 중인 세션은 /reload-plugins 또는 재시작).")


if __name__ == "__main__":
    main()
