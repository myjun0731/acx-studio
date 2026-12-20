#!/usr/bin/env python
"""SessionStart: check the state of the core initial setup.
- When the setup is already applied, only refresh the status line script and exit quietly.
- When it has not been applied, or the plugin has a new version, print one line so Claude suggests
  /core:setup to the user.
- data/deprecated-plugins.json (optional): warn about an enabled deprecated plugin, about a plugin whose elements
  moved to a destination plugin that is not enabled, and about an act skill name seen under two enabled act plugins
  (partial upgrade). Every check is fail-open: a missing or broken file prints nothing and never blocks the session.
stdout goes into the session context, so keep it short.
Runs on every SessionStart source (startup, resume, clear, compact): a resumed session also gets the version notice
and the status line refresh, and the notices come back after /clear or compaction.
stdin is read as UTF-8 bytes whatever the console code page is (non-ASCII cwd on cp949 consoles)."""
import json, os, re, shutil, sys, filecmp
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


# Plugin keys and skill folder names come from settings files (a project's .claude/ included) and installed folders: only
# names of this shape are ever printed into the session context; anything else is skipped silently (L7).
SAFE_NAME = re.compile(r"[A-Za-z0-9._@:-]{1,100}")


def safe_name(s):
    return isinstance(s, str) and SAFE_NAME.fullmatch(s) is not None


def config_dir():
    """Config folder Claude actually reads: CLAUDE_CONFIG_DIR when set, otherwise ~/.claude."""
    v = os.environ.get("CLAUDE_CONFIG_DIR")
    return Path(v).expanduser() if v else Path.home() / ".claude"


def settings_dir(cwd):
    """Folder whose .claude/ holds the project and local settings for this session: the nearest folder from cwd up to
    CLAUDE_PROJECT_DIR (both included) that has .claude/, else the project dir. When cwd is not inside
    CLAUDE_PROJECT_DIR (or it is unset) only cwd itself is used: the walk never leaves the project, so it cannot pick
    up the user's ~/.claude or another folder's settings."""
    if not cwd:
        return None
    proj = os.environ.get("CLAUDE_PROJECT_DIR")
    if not (proj and _covers(proj, cwd)):
        return Path(cwd)
    top = Path(os.path.abspath(proj))
    d = Path(os.path.abspath(cwd))
    while True:
        try:
            if (d / ".claude").is_dir():
                return d
        except Exception:
            pass
        if os.path.normcase(str(d)) == os.path.normcase(str(top)) or d.parent == d:
            return top
        d = d.parent


def enabled_state(cwd):
    """Merge enabledPlugins in user -> project -> local order and return {'<name>@<marketplace>': value}."""
    files = [config_dir() / "settings.json"]
    base = settings_dir(cwd)
    if base is not None:
        files += [base / ".claude" / "settings.json", base / ".claude" / "settings.local.json"]
    state = {}
    for f in files:
        try:
            got = json.loads(f.read_text(encoding="utf-8")).get("enabledPlugins") or {}
            state.update({k: v for k, v in got.items() if safe_name(k)})
        except Exception:
            pass
    return state


def enabled_plugins(cwd):
    """The enabled '<name>@<marketplace>' keys."""
    return [k for k, v in enabled_state(cwd).items() if v and "@" in k]


def duplicates(cwd):
    by_name = {}
    for key in enabled_plugins(cwd):
        name, _, mkt = key.partition("@")
        by_name.setdefault(name, []).append(mkt)
    return {n: m for n, m in by_name.items() if len(m) > 1}


ACT = "acx-studio"  # this marketplace (act upstream used "act")


def load_deprecated(root):
    """data/deprecated-plugins.json of this core, or None when it is missing or broken."""
    try:
        data = json.loads((root / "data" / "deprecated-plugins.json").read_text(encoding="utf-8"))
    except Exception:
        return None
    return data if isinstance(data, dict) else None


def _on(enabled, key):
    return bool(enabled.get(key))


def deprecated_notice(enabled, data):
    """One line per enabled deprecated plugin: replacements, removal version, and how to trim unused roles."""
    lines = []
    for p in (data or {}).get("plugins") or []:
        if not isinstance(p, dict) or not isinstance(p.get("name"), str):
            continue
        key = f"{p['name']}@{p.get('marketplace') or ACT}"
        if not _on(enabled, key):
            continue
        repl = ", ".join(str(r) for r in p.get("replacedBy") or [])
        remove = p.get("removeIn") or "다음 주 버전"
        hints = [f"{h['plugin']}(~{h['approxTokens']} 토큰)" for h in p.get("trimHint") or []
                 if isinstance(h, dict) and h.get("plugin") and h.get("approxTokens") is not None]
        if p.get("cascade"):
            trim = (f"쓰지 않는 역할을 줄이려면 `claude plugin uninstall {key}` 뒤 남길 역할만 "
                    f"`claude plugin install <역할>@{p.get('marketplace') or ACT}`로 다시 설치")
        else:
            trim = (f"쓰지 않는 역할을 줄이려면 `claude plugin uninstall {key}` 뒤 원치 않는 역할을 "
                    f"`claude plugin uninstall <역할>@{p.get('marketplace') or ACT}`로 제거")
        if hints:
            trim += f"(상시 비용 큰 역할: {', '.join(hints)})"
        lines.append(f"[core] {key}는 폐기된 플러그인이며 {remove}에서 제거됩니다. 대체 플러그인: {repl}. "
                     f"{trim}하도록 사용자에게 알려 주세요.")
    return lines


def partial_move_notice(enabled, data):
    """One install line per destination plugin that is off while the plugin its elements moved out of is on."""
    lines, seen = [], set()
    for e in (data or {}).get("partial") or []:
        if not isinstance(e, dict) or not isinstance(e.get("from"), str) or not isinstance(e.get("to"), dict):
            continue
        mkt = e.get("marketplace") or ACT
        if not _on(enabled, f"{e['from']}@{mkt}"):
            continue
        moved = {}
        for elem, dest in sorted(e["to"].items()):
            moved.setdefault(str(dest), []).append(str(elem))
        for dest, elems in sorted(moved.items()):
            key = f"{dest}@{mkt}"
            if key in seen or _on(enabled, key):
                continue
            seen.add(key)
            lead = "필요" if e.get("notice") == "required" else "권장"
            lines.append(f"[core] {e['from']}의 {', '.join(elems)}이(가) {dest} 플러그인으로 옮겨졌습니다. "
                         f"설치 {lead}: claude plugin install {key}")
    return lines


SCOPE_RANK = {"local": 0, "project": 1, "user": 2, "managed": 3}


def _covers(project, cwd):
    """True when cwd is the project folder or inside it."""
    try:
        a = os.path.normcase(os.path.abspath(project))
        b = os.path.normcase(os.path.abspath(cwd))
        return os.path.commonpath([a, b]) == a
    except Exception:
        return False


def _effective_record(recs, cwd):
    """The one install record that applies to this session: a local or project record whose projectPath covers cwd
    (closest scope first), else the user (or managed) record. Records of other projects never count (V112)."""
    best = None
    for r in recs:
        if not isinstance(r, dict) or not isinstance(r.get("installPath"), str):
            continue
        scope = r.get("scope") if isinstance(r.get("scope"), str) else "user"
        rank = SCOPE_RANK.get(scope)
        if rank is None:
            continue
        if scope in ("local", "project"):
            pp = r.get("projectPath")
            if not (isinstance(pp, str) and pp and cwd and _covers(pp, cwd)):
                continue
        if best is None or rank < best[0]:
            best = (rank, r)
    return best[1] if best else None


def installed_dirs(keys, cwd=None):
    """{'<name>@<marketplace>': [installPath]} for keys, from <config>/plugins/installed_plugins.json: only the record
    that applies to cwd (see _effective_record)."""
    try:
        reg = json.loads((config_dir() / "plugins" / "installed_plugins.json").read_text(encoding="utf-8"))
        reg = reg.get("plugins") or {}
    except Exception:
        return {}
    out = {}
    for k in keys:
        recs = reg.get(k)
        rec = _effective_record(recs if isinstance(recs, list) else [recs], cwd)
        if rec:
            out[k] = [rec["installPath"]]
    return out


def duplicate_skills(plugin_dirs):
    """[(skill, sorted plugin keys)] for skill names found in two or more plugins. plugin_dirs: key -> dir(s)."""
    owners = {}
    for key, dirs in plugin_dirs.items():
        names = set()
        for d in [dirs] if isinstance(dirs, str) else dirs:
            try:
                names |= {c.name for c in (Path(d) / "skills").iterdir()
                          if safe_name(c.name) and (c / "SKILL.md").is_file()}
            except Exception:
                pass
        for n in names:
            owners.setdefault(n, []).append(key)
    return [(n, sorted(ks)) for n, ks in sorted(owners.items()) if len(ks) > 1]


def skill_dup_notice(enabled, data, cwd=None):
    """Warn when an act skill name shows under two enabled act plugins (partial upgrade, REQ-039)."""
    keys = [k for k, v in enabled.items() if v and k.endswith("@" + ACT)]
    dups = duplicate_skills(installed_dirs(keys, cwd))
    if not dups:
        return []
    deprecated = {f"{p['name']}@{p.get('marketplace') or ACT}" for p in (data or {}).get("plugins") or []
                  if isinstance(p, dict) and isinstance(p.get("name"), str)}
    stale = sorted({k for _, ks in dups for k in ks if k in deprecated})
    if not stale and "dev-toolkit@" + ACT in {k for _, ks in dups for k in ks}:
        stale = ["dev-toolkit@" + ACT]
    items = ", ".join(f"{n} ({' / '.join(ks)})" for n, ks in dups)
    if stale:
        fix = " / ".join(f"claude plugin update {k}" for k in stale)
        how = f"구 버전을 껍데기로 갱신하도록({fix}) 알려 주세요."
    else:
        how = "한쪽을 갱신하거나 끄도록(claude plugin update <이름>@acx-studio) 알려 주세요."
    return [f"[core] 같은 스킬이 acx-studio의 여러 플러그인에서 보입니다(부분 업그레이드): {items}. 사용자에게 {how}"]


def main():
    try:
        payload = json.loads(sys.stdin.buffer.read().decode("utf-8", "replace") or "{}")
    except Exception:
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    cwd = payload.get("cwd")
    try:
        dup = duplicates(cwd if isinstance(cwd, str) else None)
    except Exception:
        dup = {}
    if dup:
        items = ", ".join(f"{n} ({' / '.join(m)})" for n, m in sorted(dup.items()))
        print(f"[core] 같은 이름의 플러그인이 여러 마켓플레이스에서 켜져 있습니다: {items}. "
              "스킬·커맨드가 중복되니 사용자에게 한쪽을 끄도록(claude plugin disable <이름>@<마켓>) 알려 주세요.")
    root = Path(os.environ.get("CLAUDE_PLUGIN_ROOT") or Path(__file__).resolve().parents[1])
    try:
        enabled = enabled_state(cwd if isinstance(cwd, str) else None)
        data = load_deprecated(root)
    except Exception:
        enabled, data = {}, None
    here = cwd if isinstance(cwd, str) and cwd else None
    checks = (deprecated_notice, partial_move_notice, lambda e, d: skill_dup_notice(e, d, here))
    for check in checks:
        try:
            lines = check(enabled, data)
        except Exception:
            lines = []
        for line in lines:
            print(line)
    managed = config_dir() / "managed" / "core"
    try:
        version = json.loads((root / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8")).get("version")
    except Exception:
        version = None
    try:
        applied = json.loads((managed / "applied.json").read_text(encoding="utf-8")).get("version")
    except Exception:
        applied = None

    src, dst = root / "scripts" / "statusline.py", managed / "statusline.py"
    if dst.exists() and src.exists() and not filecmp.cmp(src, dst, shallow=False):
        try:
            shutil.copy2(src, dst)
        except Exception:
            pass

    if applied is None:
        print("[core] 초기 설정(/core:setup)이 아직 적용되지 않았습니다. 적절한 때 사용자에게 한 번 실행을 제안하세요.")
    elif version and applied != version:
        print(f"[core] core 플러그인이 {applied} → {version} 으로 바뀌었습니다. 설정 변경분이 있을 수 있으니 /core:setup 재실행을 제안하세요.")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
