#!/usr/bin/env python
"""core:setup migrate: check user settings for names that moved in the act 3.0.0 plugin taxonomy (REQ-032).

The default is read-only (nothing is written). Pass --apply to rewrite permission rules.

What it reads
  settings files   <config>/settings.json (user), <project>/.claude/settings.json (project),
                   <project>/.claude/settings.local.json (local)
  data             plugins/core/data/deprecated-plugins.json (design 2.3): "moved" rows {from, to} and
                   "partial" rows {from, to: {name: plugin}}, "plugins" rows {name, marketplace, replacedBy, removeIn}

What it reports (one line each, sorted by scope order user, project, local)
  SUGGEST <scope> permissions.<list> <old rule> -> <new rule>
          a rule naming a moved element by its old plugin prefix, e.g. the dev-toolkit rule for the skill
          architecture-decision-records -> Skill(arch:architecture-decision-records)       (AC-032-1, AC-102-4)
  REVIEW  <scope> permissions.<list> <rule>
          a rule naming a deprecated plugin with no one-to-one replacement (for example a wildcard); left as is
  ORPHAN  enabledPlugins <scope> <plugin@marketplace>   a deprecated (shell) plugin key left in enabledPlugins
  ORPHAN  cache plugins/cache/<marketplace>/            a cache folder whose marketplace is not registered
          Orphans are only reported. Nothing is ever deleted                                  (AC-032-3)

--apply rewrites only the SUGGEST rules. Each settings file that changes is first copied to
<file>.bak-migrate-<timestamp> (settings.json.bak-*); the file is written only after the copy succeeded  (AC-032-2).

Usage
  python migrate.py                                  # preview (read-only)
  python migrate.py --apply                          # back up, then rewrite permission rules
  Options: --config-dir D (default CLAUDE_CONFIG_DIR, otherwise ~/.claude), --project P (default: current folder),
           --data FILE (deprecated-plugins.json to read; for tests)
A project or local settings file is written only when its real path (links resolved) is inside the project, and no
file is written when it changed after it was read (size, mtime or sha256 differ): that file is skipped with a SKIP line.
Exit code: 0 on success (with or without suggestions), 1 when a file cannot be read (nothing changed), or when a
file was skipped (outside the project, changed after the read) or could not be backed up or written. A backup or write
failure does not stop the run: the other files are still processed, and the last line counts written, skipped and
failed files, so a partly applied run is never reported as "nothing changed".
"""
import argparse, hashlib, json, os, re, shutil, sys, tempfile, time
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

PLUGIN_ROOT = Path(__file__).resolve().parents[2]          # .../core
DEFAULT_DATA = PLUGIN_ROOT / "data" / "deprecated-plugins.json"
PERMISSION_LISTS = ("allow", "deny", "ask")
TAG = "[core:migrate]"


def fail(msg):
    """Stop before writing: report the cause in one line and exit (nothing is changed)."""
    print(f"{TAG} {msg} — 아무것도 바꾸지 않았습니다.", file=sys.stderr)
    sys.exit(1)


def read_settings_text(p):
    """Decode a settings file: UTF-16 when it starts with a UTF-16 BOM, otherwise UTF-8 with an optional BOM."""
    raw = Path(p).read_bytes()
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16")
    return raw.decode("utf-8-sig")


def load_json(p, default):
    """Read a JSON file; default when missing. Explain and exit when it is broken or not an object."""
    try:
        data = json.loads(read_settings_text(p))
    except FileNotFoundError:
        return default
    except (json.JSONDecodeError, UnicodeDecodeError) as e:
        fail(f"{Path(p).as_posix()} 가 올바른 JSON 이 아닙니다 ({e}). 고치거나 백업에서 되돌린 뒤 다시 실행하세요")
    except OSError as e:
        fail(f"{Path(p).as_posix()} 를 읽을 수 없습니다 ({e})")
    if not isinstance(data, dict):
        fail(f"{Path(p).as_posix()} 의 최상위가 JSON 객체({{...}})가 아닙니다 ({type(data).__name__})")
    return data


# ---------------------------------------------------------------- data

def load_data(path):
    """Return (renames: dict old 'plugin:name' -> new, deprecated: dict 'name@marketplace' -> row, old plugin names)."""
    data = load_json(path, None)
    if data is None:
        fail(f"이행 데이터 {Path(path).as_posix()} 가 없습니다. core 플러그인을 업데이트하거나 --data 로 지정하세요")
    renames = {}
    for row in data.get("moved") or []:
        if isinstance(row, dict) and isinstance(row.get("from"), str) and isinstance(row.get("to"), str):
            renames[row["from"]] = row["to"]
    for row in data.get("partial") or []:
        if not isinstance(row, dict) or not isinstance(row.get("from"), str) or not isinstance(row.get("to"), dict):
            continue
        for name, dest in row["to"].items():
            if isinstance(dest, str):
                renames.setdefault(f"{row['from']}:{name}", f"{dest}:{name}")
    deprecated = {}
    for row in data.get("plugins") or []:
        if isinstance(row, dict) and isinstance(row.get("name"), str):
            deprecated[f"{row['name']}@{row.get('marketplace') or 'act'}"] = row
    old_plugins = {k.split("@", 1)[0] for k in deprecated}
    return renames, deprecated, old_plugins


def rename_pattern(renames):
    """One regex for every old 'plugin:name' token, longest first, bounded so 'x:ab' never matches inside 'x:abc'."""
    if not renames:
        return None
    alts = "|".join(re.escape(k) for k in sorted(renames, key=lambda k: (-len(k), k)))
    return re.compile(r"(?<![\w.-])(?:" + alts + r")(?![\w-])")


def rewrite_rule(rule, pat, renames):
    return pat.sub(lambda m: renames[m.group(0)], rule) if pat else rule


def names_old_plugin(rule, old_plugins):
    return any(re.search(r"(?<![\w.-])" + re.escape(p) + r":", rule) for p in old_plugins)


# ---------------------------------------------------------------- scan

def settings_files(config_dir, project):
    """(scope, label, path) for each settings file, in scope order. Missing files are skipped by the caller."""
    out = [("user", "settings.json", config_dir / "settings.json")]
    if project is not None:
        out.append(("project", ".claude/settings.json", project / ".claude" / "settings.json"))
        out.append(("local", ".claude/settings.local.json", project / ".claude" / "settings.local.json"))
    # The project folder can be the config folder's parent (~/.claude is ~/ + .claude): never read one file twice.
    seen, uniq = set(), []
    for scope, label, p in out:
        try:
            key = os.path.normcase(os.path.realpath(p))
        except OSError:
            key = str(p)
        if key in seen:
            continue
        seen.add(key)
        uniq.append((scope, label, p))
    return uniq


def scan_settings(obj, scope, pat, renames, old_plugins, deprecated):
    """Return (suggestions [(list, index, old, new)], review lines, orphan lines) for one settings object."""
    sugg, review, orphans = [], [], []
    perms = obj.get("permissions")
    if isinstance(perms, dict):
        for lst in PERMISSION_LISTS:
            rules = perms.get(lst)
            if not isinstance(rules, list):
                continue
            for i, rule in enumerate(rules):
                if not isinstance(rule, str):
                    continue
                new = rewrite_rule(rule, pat, renames)
                if new != rule:
                    sugg.append((lst, i, rule, new))
                    if names_old_plugin(new, old_plugins):
                        review.append(f"REVIEW {scope} permissions.{lst} {new}")
                elif names_old_plugin(rule, old_plugins):
                    review.append(f"REVIEW {scope} permissions.{lst} {rule}")
    enabled = obj.get("enabledPlugins")
    if isinstance(enabled, dict):
        for key in sorted(enabled):
            row = deprecated.get(key)
            if row is None:
                continue
            repl = ", ".join(row.get("replacedBy") or [])
            when = row.get("removeIn")
            note = "폐기된 껍데기 플러그인" + (f", {when}에서 제거" if when else "") + (f"; 대체: {repl}" if repl else "")
            orphans.append(f"ORPHAN enabledPlugins {scope} {key} ({note}; 지우지 않음)")
    return sugg, review, orphans


def registered_marketplaces(config_dir, settings_objs):
    names = set(load_json(config_dir / "plugins" / "known_marketplaces.json", {}))
    for obj in settings_objs:
        extra = obj.get("extraKnownMarketplaces")
        if isinstance(extra, dict):
            names.update(extra)
    return names


def orphan_caches(config_dir, settings_objs):
    """Cache folders under <config>/plugins/cache/ whose marketplace is not registered. Skipped when no registry exists."""
    cache = config_dir / "plugins" / "cache"
    if not cache.is_dir() or not (config_dir / "plugins" / "known_marketplaces.json").is_file():
        return []
    known = registered_marketplaces(config_dir, settings_objs)
    out = []
    for d in sorted(p.name for p in cache.iterdir() if p.is_dir()):
        if d not in known:
            out.append(f"ORPHAN cache plugins/cache/{d}/ (등록되지 않은 마켓의 캐시; 지우지 않음)")
    return out


# ---------------------------------------------------------------- write

def write_target(p):
    """Write through a symlink to the file it points to, so the link itself stays a link."""
    return Path(os.path.realpath(p))


def inside(path, root):
    """True when path (links resolved) lies inside root (links resolved)."""
    a, b = os.path.normcase(os.path.realpath(path)), os.path.normcase(os.path.realpath(root))
    try:
        return os.path.commonpath([a, b]) == b
    except ValueError:
        return False


def fingerprint(p):
    """(size, mtime_ns, sha256) of the file a settings path writes to; None when it cannot be read."""
    t = write_target(p)
    try:
        st = os.stat(t)
        with open(t, "rb") as f:
            digest = hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None
    return (st.st_size, st.st_mtime_ns, digest)


class Changed(Exception):
    """The file changed after it was read: it is not written."""


def write_atomic(p, text, expect=None):
    """Write to a private temporary file (mkstemp) next to the target and swap it in, so an interruption never leaves a
    half-written original. With expect (a fingerprint), raise Changed instead of replacing a file that changed since."""
    p = write_target(p)
    fd, tmp = tempfile.mkstemp(prefix=f".{p.name}.", suffix=".tmp", dir=str(p.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        if expect is not None and fingerprint(p) != expect:
            raise Changed(p.name)
        os.replace(tmp, p)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def backup(p):
    """Copy p to <name>.bak-migrate-<timestamp>[-n] next to it. Return the backup path; OSError when the copy fails."""
    src = write_target(p)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    bak = src.with_name(f"{src.name}.bak-migrate-{stamp}")
    n = 1
    while bak.exists():
        bak = src.with_name(f"{src.name}.bak-migrate-{stamp}-{n}")
        n += 1
    shutil.copy2(src, bak)
    return bak


# ---------------------------------------------------------------- main

def main(argv=None):
    ap = argparse.ArgumentParser(description="act 3.0.0 이동에 맞춰 사용자 설정의 권한 규칙을 점검한다 (기본 읽기 전용)")
    ap.add_argument("--config-dir", default=None, help="설정 폴더. 생략하면 CLAUDE_CONFIG_DIR, 그것도 없으면 ~/.claude")
    ap.add_argument("--project", default=None, help="프로젝트 폴더(.claude/settings*.json). 생략하면 현재 폴더")
    ap.add_argument("--data", default=None, help="deprecated-plugins.json 경로 (테스트용)")
    ap.add_argument("--apply", action="store_true", help="백업을 만든 뒤 SUGGEST 규칙을 바꿔 쓴다")
    a = ap.parse_args(argv)

    config_dir = Path(a.config_dir or os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
    project = Path(a.project) if a.project else Path.cwd()
    renames, deprecated, old_plugins = load_data(Path(a.data) if a.data else DEFAULT_DATA)
    pat = rename_pattern(renames)

    files = []          # (scope, label, path, obj, suggestions)
    for scope, label, p in settings_files(config_dir, project):
        if not p.is_file():
            continue
        fp = fingerprint(p)                    # taken before the read: a change after it shows up at write time
        files.append([scope, label, p, load_json(p, {}), None, fp])

    lines, reviews, orphans = [], [], []
    for f in files:
        scope, _label, _p, obj, _, _fp = f
        sugg, rev, orph = scan_settings(obj, scope, pat, renames, old_plugins, deprecated)
        f[4] = sugg
        lines += [f"SUGGEST {scope} permissions.{lst} {old} -> {new}" for lst, _i, old, new in sugg]
        reviews += rev
        orphans += orph
    orphans += orphan_caches(config_dir, [f[3] for f in files])

    for line in lines + reviews + orphans:
        print(line)
    n_sugg = len(lines)
    summary = f"suggestions={n_sugg} review={len(reviews)} orphans={len(orphans)}"

    if not a.apply:
        tail = " --apply 로 실행하면 백업 뒤 SUGGEST 규칙을 바꿉니다." if n_sugg else ""
        print(f"{TAG} preview {summary}. 아무것도 쓰지 않았습니다.{tail}")
        return 0

    written = skipped = failed = 0
    changed_msg = "읽은 뒤 파일이 바뀌었습니다; 쓰지 않음. 다시 실행하세요"
    for scope, label, p, obj, sugg, fp in files:
        if not sugg:
            continue
        if scope in ("project", "local") and not inside(p, project):
            print(f"SKIP {scope} {label} (실제 경로가 프로젝트 밖을 가리킵니다; 쓰지 않음)")
            skipped += 1
            continue
        if fp is None or fingerprint(p) != fp:
            print(f"SKIP {scope} {label} ({changed_msg})")
            skipped += 1
            continue
        perms = obj["permissions"]
        for lst, i, _old, new in sugg:
            perms[lst][i] = new
        try:
            bak = backup(p)
        except OSError as e:
            print(f"FAIL {scope} {label} (백업을 만들 수 없어 쓰지 않음: {e})")
            failed += 1
            continue
        print(f"BACKUP {scope} {label} -> {bak.name}")
        try:
            write_atomic(p, json.dumps(obj, ensure_ascii=False, indent=2) + "\n", expect=fp)
        except Changed:
            print(f"SKIP {scope} {label} ({changed_msg})")
            skipped += 1
            continue
        except OSError as e:
            # Keep going: earlier files may already be written, so never claim that nothing changed.
            print(f"FAIL {scope} {label} (쓸 수 없음: {e}; 이 파일은 그대로. 백업: {bak.as_posix()})")
            failed += 1
            continue
        written += 1
    tail = " FAIL 줄의 원인(권한·잠금 등)을 고친 뒤 --apply 를 다시 실행하세요." if failed else ""
    print(f"{TAG} applied {summary} files={written} skipped={skipped} failed={failed}. "
          f"변경은 다음 세션부터 적용됩니다. 고아 항목은 지우지 않았습니다.{tail}")
    return 1 if skipped or failed else 0


if __name__ == "__main__":
    sys.exit(main())
