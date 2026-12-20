#!/usr/bin/env python
"""Offline release drill: fresh install -> update -> deliberately failed upgrade -> verified rollback, for the Claude
and the Codex side of the acx marketplace, on copies of the real manifests and payloads. Python stdlib + node.

Nothing outside one temporary sandbox is written. No `claude`/`codex` CLI runs, no real plugin is installed, no git
write happens (`--source head` only reads with `git archive`), and the Python process refuses network connections (child processes are not sandboxed).

Releases (built in the sandbox from the source tree, with the existing release tooling)
  A  the source tree as is (.claude-plugin, .agents, plugins, codex, scripts/gen_codex.cjs).
     `node scripts/gen_codex.cjs --check` must pass in the copy: the Codex side must match the Claude source.
  B  A + next marketplace version (release.py next_version / set_marketplace_version for --stage) + one plugin
     (--plugin, default core) with a patch version bump and a changed Codex skill; Codex side regenerated with
     gen_codex.cjs and checked again.
  C  B + next version + the same plugin and a second, later plugin bumped the same way. After C is published (its
     per-file sha256 list recorded) one payload file of the later plugin is tampered with: a corrupted delivery.

Every release is published with the checks the hosts rely on: Claude entries resolve to ./plugins/<p> with a
plugin.json of the same name and a version, same-marketplace dependencies exist (cross-marketplace ones are counted,
not resolved: offline); Codex entries are local, belong to a Claude plugin, carry the same name and version, and their
skills folder holds only skills whose metadata.hosts include codex. Between releases the release.py rule is checked
on content digests: a plugin whose content changed must change its version, and only the bumped plugins changed.

Simulated install (per host, a version-keyed cache like the CLIs: <home>/plugins/cache/<market>/<plugin>/<version>
+ <home>/plugins/installed.json). A plugin is (re)installed only when its version string differs. Each payload is
staged, verified against the release's sha256 list, then moved into place and recorded; the registry is written
after every plugin, so a failure part way leaves a real partial state. Before an upgrade the home is backed up; any
failure restores it and the restored tree digest must equal the one taken before the upgrade.

Scenario per host (claude, codex)
  fresh-install    empty home -> A; every plugin installed and byte-identical to A
  update           A -> B; only the bumped plugin reinstalled, the old version folder removed
  failed-upgrade   B -> C fails on the tampered plugin after the earlier bumped plugin was already switched to C
  auto-rollback    the home is restored: tree digest equals the B state, B verifies again
  rollback         explicit downgrade B -> A (pinning the previous release); tree digest equals the fresh A install

Usage
  python scripts/release_drill.py                      # worktree copy, stage dev-beta, both hosts
  python scripts/release_drill.py --source head        # git archive HEAD (ignores uncommitted edits of others)
  python scripts/release_drill.py --json --keep        # JSON report, keep the sandbox for inspection
  options: --stage dev-beta|public-beta|rc|rsr  --plugin <name>  --hosts claude,codex  --workdir <empty dir>

Exit: 0 every check passed, 1 a check failed, 2 the drill could not run (node missing, unsafe workdir, bad option).
"""
import argparse, hashlib, importlib.util, io, json, os, re, shutil, socket, subprocess, sys, tarfile, tempfile, time
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

ROOT = Path(__file__).resolve().parents[1]
TREE_PARTS = (".claude-plugin", ".agents", "plugins", "codex")
TOOLS = ("scripts/gen_codex.cjs",)
CLAUDE_MARKET = (".claude-plugin", "marketplace.json")
CODEX_MARKET = (".agents", "plugins", "marketplace.json")
MANIFEST_DIR = {"claude": ".claude-plugin", "codex": ".codex-plugin"}
SKIP_NAMES = {".git", "__pycache__", "node_modules", ".act", ".acx", ".sdlc", ".runguard"}
STAGES = ("dev-beta", "public-beta", "rc", "rsr")  # ga keeps the base version, so it cannot make B and C
CHILD_TIMEOUT = 300
FM_RE = re.compile(r"^---\r?\n([\s\S]*?)\r?\n---")
HOSTS_RE = re.compile(r"^metadata:[ \t]*\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+hosts:[ \t]*\[([^\]]*)\]", re.M)  # gen_codex.cjs

SANDBOX = None  # set once by make_sandbox(); every write goes through guard()


class EnvError(Exception):
    """The drill cannot run here (exit 2)."""


class DrillError(Exception):
    """A release or install check failed (a FAIL result, exit 1)."""


class UpgradeFailed(Exception):
    def __init__(self, msg, partial, restored):
        Exception.__init__(self, msg)
        self.msg, self.partial, self.restored = msg, partial, restored


# ---------------------------------------------------------------- isolation

def deny_network():
    """No connection can leave this process (the drill is offline by design)."""
    def refuse(*_a, **_k):
        raise OSError("release_drill: network access is disabled")
    socket.create_connection = refuse
    socket.getaddrinfo = refuse
    socket.socket.connect = refuse
    socket.socket.connect_ex = refuse


def _norm(p):
    return os.path.normcase(os.path.realpath(os.path.abspath(str(p))))


def _inside(child, parent):
    c, p = _norm(child), _norm(parent)
    return c == p or c.startswith(p.rstrip(os.sep) + os.sep)


def _protected():
    """Folders the sandbox must neither be in nor contain: the repository and the real host config homes."""
    homes = {os.path.expanduser("~"), os.environ.get("HOME") or "", os.environ.get("USERPROFILE") or ""}
    out = [str(ROOT)]
    for h in sorted(x for x in homes if x):
        out += [os.path.join(h, ".claude"), os.path.join(h, ".codex"), os.path.join(h, ".agents")]
    for v in ("CLAUDE_CONFIG_DIR", "CODEX_HOME"):
        if os.environ.get(v):
            out.append(os.environ[v])
    return out


def make_sandbox(workdir):
    global SANDBOX
    if workdir:
        sb = os.path.abspath(workdir)
        if os.path.exists(sb) and (not os.path.isdir(sb) or os.listdir(sb)):
            raise EnvError("--workdir must not exist or be empty")
    else:
        sb = tempfile.mkdtemp(prefix="acxdrill-")
    for p in _protected():
        if _inside(sb, p) or _inside(p, sb):
            raise EnvError("unsafe sandbox: it overlaps the repository or a real host config folder")
    os.makedirs(sb, exist_ok=True)
    SANDBOX = sb
    return Path(sb)


def guard(p):
    if SANDBOX is None or not _inside(p, SANDBOX):
        raise EnvError("refusing to write outside the drill sandbox: %s" % p)


def rmtree(p):
    p = str(p)
    if not os.path.lexists(p):
        return
    guard(p)

    def onerr(func, path, _exc):
        try:
            os.chmod(path, 0o700)
            func(path)
        except OSError:
            pass
    if os.path.isdir(p) and not os.path.islink(p):
        if sys.version_info >= (3, 12):
            shutil.rmtree(p, onexc=onerr)
        else:
            shutil.rmtree(p, onerror=onerr)
    else:
        os.remove(p)
    if os.path.lexists(p):
        raise OSError("could not remove %s" % p)


def _skip(_dir, names):
    return {n for n in names if n in SKIP_NAMES or n.endswith(".pyc")}


def copytree(src, dst, payload=True):
    """Copy a folder into the sandbox. payload=True drops caches (same set digests() skips); False copies exactly."""
    guard(dst)
    shutil.copytree(str(src), str(dst), ignore=_skip if payload else None)


def replace_dir(src, dst):
    """os.replace with a short retry: on Windows a scanner may hold a fresh file for a moment."""
    guard(src)
    guard(dst)
    for i in range(6):
        try:
            os.replace(str(src), str(dst))
            return
        except PermissionError:
            if i == 5:
                raise
            time.sleep(0.25)


def write_text(p, text):
    guard(p)
    Path(p).parent.mkdir(parents=True, exist_ok=True)
    with open(str(p), "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def read_json(p):
    try:
        with open(str(p), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError) as e:
        raise DrillError("cannot read %s: %s" % (Path(p).name, type(e).__name__))


def child_env(home):
    """Environment of a child process: no host CLI, model or git variables, home inside the sandbox."""
    drop = ("CLAUDE", "ANTHROPIC", "CODEX", "OPENAI", "GIT_", "NODE_OPTIONS", "NPM_CONFIG")
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(drop)}
    env.update({"HOME": str(home), "USERPROFILE": str(home)})
    return env


def sanitize(text):
    text = str(text)
    reps = [(str(ROOT), "<REPO>")]
    if SANDBOX:
        reps += [(SANDBOX, "<DRILL>"), (os.path.realpath(SANDBOX), "<DRILL>")]
    reps.sort(key=lambda x: -len(x[0]))
    for path, token in reps:
        for v in {path, path.replace("\\", "/"), path.replace("\\", "\\\\")}:
            text = text.replace(v, token)
    return text


# ---------------------------------------------------------------- digests

def sha256_file(p):
    h = hashlib.sha256()
    with open(str(p), "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def digests(root):
    """{relative posix path: sha256} of a payload folder (caches skipped, same set copytree(payload=True) drops)."""
    out, root = {}, str(root)
    for d, dirs, files in os.walk(root, followlinks=True):
        dirs[:] = sorted(x for x in dirs if x not in SKIP_NAMES)
        for f in files:
            if f.endswith(".pyc"):
                continue
            p = os.path.join(d, f)
            out[os.path.relpath(p, root).replace(os.sep, "/")] = sha256_file(p)
    return out


def files_digest(files):
    h = hashlib.sha256()
    for k in sorted(files):
        h.update(("%s\0%s\n" % (k, files[k])).encode("utf-8"))
    return h.hexdigest()


def tree_digest(path):
    """Exact state of a folder: every directory (empty ones too) and every file's content."""
    path = str(path)
    if not os.path.exists(path):
        return "absent"
    h = hashlib.sha256()
    for d, dirs, files in os.walk(path):
        dirs.sort()
        rel = os.path.relpath(d, path).replace(os.sep, "/")
        h.update(("d %s\n" % rel).encode("utf-8"))
        for f in sorted(files):
            h.update(("f %s/%s %s\n" % (rel, f, sha256_file(os.path.join(d, f)))).encode("utf-8"))
    return h.hexdigest()


# ---------------------------------------------------------------- release tooling

def load_release_module():
    """scripts/release.py, the existing release tool: version computation and the marketplace version writer."""
    spec = importlib.util.spec_from_file_location("acx_release_tool", str(ROOT / "scripts" / "release.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def set_market_version(rel, tree, version):
    """release.set_marketplace_version on the sandbox copy (its ROOT pointed at the copy for the call only)."""
    guard(Path(tree, *CLAUDE_MARKET))
    old = rel.ROOT
    rel.ROOT = Path(tree)
    try:
        rel.set_marketplace_version(version)
    except SystemExit as e:
        raise DrillError("release.set_marketplace_version: %s" % e)
    finally:
        rel.ROOT = old
    got = (read_json(Path(tree, *CLAUDE_MARKET)).get("metadata") or {}).get("version")
    if got != version:
        raise DrillError("marketplace version is %s after setting %s" % (got, version))


def run_gen_codex(node, tree, check):
    """The existing generator, run inside the copy (it resolves its root from its own location)."""
    script = Path(tree, "scripts", "gen_codex.cjs")
    argv = [node, str(script)] + (["--check"] if check else [])
    try:
        p = subprocess.run(argv, cwd=str(tree), env=child_env(Path(SANDBOX, "home")), stdin=subprocess.DEVNULL,
                           capture_output=True, timeout=CHILD_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise DrillError("gen_codex.cjs could not run: %s" % type(e).__name__)
    out = (p.stdout + p.stderr).decode("utf-8", "replace").replace("\r\n", "\n").strip().splitlines()
    return p.returncode, " / ".join(out[-3:])


def materialize(source, dest):
    """Release A: the source tree's marketplace parts and the generator, copied into dest."""
    guard(dest)
    os.makedirs(str(dest))
    parts = [p for p in TREE_PARTS if (ROOT / p).exists()] + [t for t in TOOLS if (ROOT / t).exists()]
    if source == "worktree":
        for p in parts:
            if (ROOT / p).is_dir():
                copytree(ROOT / p, Path(dest, p))
            else:
                guard(Path(dest, p))
                Path(dest, p).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(str(ROOT / p), str(Path(dest, p)))
        return
    # head: read-only `git archive`, no lock files, no index refresh
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")}
    env.update({"GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0"})
    try:
        p = subprocess.run(["git", "-C", str(ROOT), "archive", "--format=tar", "HEAD", "--"] + parts,
                           env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=CHILD_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise EnvError("git archive could not run: %s" % type(e).__name__)
    if p.returncode != 0:
        raise EnvError("git archive HEAD failed: %s" % p.stderr.decode("utf-8", "replace").strip()[-200:])
    with tarfile.TarFile(fileobj=io.BytesIO(p.stdout)) as tf:
        for m in tf.getmembers():
            if not (m.isdir() or m.isfile()) or not _inside(dest / m.name, dest):
                raise EnvError("unsafe archive member")
        if not hasattr(tarfile, "data_filter"):
            raise EnvError("--source head requires tarfile.data_filter")
        tf.extractall(str(dest), filter="data")


def inside(base, rel):
    p = Path(base, rel).resolve()
    if not _inside(p, Path(base).resolve()):
        raise DrillError("source escapes the release tree: %s" % rel)
    return p


def skill_hosts(skill_md):
    try:
        text = Path(skill_md).read_text(encoding="utf-8")
    except OSError:
        return None
    m = FM_RE.match(text)
    h = HOSTS_RE.search(m.group(1)) if m else None
    return [s.strip() for s in h.group(1).split(",") if s.strip()] if h else None


def codex_skills(skills_dir):
    d = Path(skills_dir)
    if not d.is_dir():
        return []
    return sorted(s.name for s in d.iterdir()
                  if (s / "SKILL.md").is_file() and "codex" in (skill_hosts(s / "SKILL.md") or []))


def _deps(items, market):
    local, external = [], []
    for d in items or []:
        if isinstance(d, str):
            name, _, mk = d.partition("@")
        elif isinstance(d, dict):
            name, mk = d.get("name") or "", d.get("marketplace") or ""
        else:
            continue
        (local if not mk or mk == market else external).append(name)
    return local, external


def publish(tree, label):
    """Freeze a release tree: both marketplaces checked and every payload's sha256 list recorded."""
    tree = Path(tree)
    cm, xm = read_json(Path(tree, *CLAUDE_MARKET)), read_json(Path(tree, *CODEX_MARKET))
    market, version = cm.get("name"), (cm.get("metadata") or {}).get("version")
    if not market or not version:
        raise DrillError("%s: marketplace.json needs name and metadata.version" % label)
    if xm.get("name") != market:
        raise DrillError("%s: Codex marketplace name %r differs from %r" % (label, xm.get("name"), market))
    claude, external = {}, 0
    for e in cm.get("plugins") or []:
        name, src = e.get("name"), e.get("source")
        if not (isinstance(src, str) and src.startswith("./")):
            raise DrillError("%s: %s has no local ./ source" % (label, name))
        pdir = inside(tree, src)
        man = read_json(pdir / ".claude-plugin" / "plugin.json")
        if man.get("name") != name or not man.get("version"):
            raise DrillError("%s: claude %s plugin.json name/version mismatch" % (label, name))
        local, ext = _deps(man.get("dependencies"), market)
        external += len(ext)
        claude[name] = {"version": man["version"], "source": src, "files": digests(pdir), "deps": local}
    for name, info in claude.items():
        for d in info["deps"]:
            if d not in claude:
                raise DrillError("%s: claude %s depends on %s, not in the marketplace" % (label, name, d))
    codex = {}
    for e in xm.get("plugins") or []:
        name, s = e.get("name"), e.get("source") or {}
        path = s.get("path") if isinstance(s, dict) else None
        if not isinstance(s, dict) or s.get("source") != "local" or not str(path or "").startswith("./"):
            raise DrillError("%s: codex %s source is not local ./" % (label, name))
        if name not in claude:
            raise DrillError("%s: codex %s has no Claude plugin" % (label, name))
        pdir = inside(tree, path)
        man = read_json(pdir / ".codex-plugin" / "plugin.json")
        if man.get("name") != name or man.get("version") != claude[name]["version"]:
            raise DrillError("%s: codex %s manifest %s@%s, Claude plugin %s" % (
                label, name, man.get("name"), man.get("version"), claude[name]["version"]))
        sdir = inside(pdir, man.get("skills") or "./skills/")
        all_skills = sorted(x.name for x in sdir.iterdir() if (x / "SKILL.md").is_file()) if sdir.is_dir() else []
        ok_skills = codex_skills(sdir)
        if not ok_skills or ok_skills != all_skills:
            raise DrillError("%s: codex %s skills folder holds %d skills, %d for codex"
                             % (label, name, len(all_skills), len(ok_skills)))
        codex[name] = {"version": man["version"], "source": path, "files": digests(pdir)}
    return {"label": label, "tree": str(tree), "market": market, "version": version, "externalDeps": external,
            "hosts": {"claude": claude, "codex": codex}}


def release_rule(old, new, host, bumped):
    """release.py rule 3-b on digests: changed content needs a new version; only the bumped plugins changed."""
    o, n = old["hosts"][host], new["hosts"][host]
    changed = sorted(p for p in n if p in o and n[p]["files"] != o[p]["files"])
    unbumped = sorted(p for p in changed if n[p]["version"] == o[p]["version"])
    errs = []
    if unbumped:
        errs.append("content changed, version kept: " + ", ".join(unbumped))
    if changed != sorted(bumped):
        errs.append("changed %s, bumped %s" % (changed, sorted(bumped)))
    if set(o) != set(n):
        errs.append("plugin set changed: +%s -%s" % (sorted(set(n) - set(o)), sorted(set(o) - set(n))))
    return errs


def bump_plugin(rel, tree, name, marker):
    """Patch version bump of plugins/<name> and a changed first Codex skill; returns (old, new, skill)."""
    pj = Path(tree, "plugins", name, ".claude-plugin", "plugin.json")
    text = pj.read_text(encoding="utf-8")
    old = json.loads(text).get("version") or ""
    base = rel.base_version(old)
    parts = base.split(".")
    if not parts or not all(x.isdigit() for x in parts):
        raise DrillError("%s: version %r is not x.y.z" % (name, old))
    parts[-1] = str(int(parts[-1]) + 1)
    new = ".".join(parts)
    text2, n = re.subn(r'("version"\s*:\s*")' + re.escape(old) + '"', r"\g<1>" + new + '"', text, count=1)
    if n != 1:
        raise DrillError("%s: version line not found" % name)
    write_text(pj, text2)
    if json.loads(text2).get("version") != new:
        raise DrillError("%s: top-level version not bumped" % name)
    skills = codex_skills(Path(tree, "plugins", name, "skills"))
    if not skills:
        raise DrillError("%s: no Codex skill to change" % name)
    md = Path(tree, "plugins", name, "skills", skills[0], "SKILL.md")
    write_text(md, md.read_text(encoding="utf-8").rstrip("\n") + "\n\n<!-- release drill: %s -->\n" % marker)
    return old, new, skills[0]


def tamper(release, name):
    """Corrupt one published payload file of <name> on both hosts (after publish: a broken delivery)."""
    tree = Path(release["tree"])
    done = set()
    for host in ("claude", "codex"):
        info = release["hosts"][host].get(name)
        if not info:
            continue
        pdir = inside(tree, info["source"])
        target = sorted(k for k in info["files"] if k.startswith("skills/") and k.endswith("/SKILL.md"))
        if not target:
            raise DrillError("%s: no skill file to tamper with" % name)
        p = pdir / target[0]
        if _norm(p) in done:
            continue
        done.add(_norm(p))
        guard(p)
        with open(str(p), "ab") as f:
            f.write(b"\nTAMPERED BY RELEASE DRILL\n")
    return len(done)


# ---------------------------------------------------------------- simulated host installs

class Host(object):
    def __init__(self, name, home):
        self.name = name
        self.home = Path(home)
        self.plugins = self.home / "plugins"
        self.registry = self.plugins / "installed.json"
        self.staging = self.plugins / ".staging"
        self.backup = Path(str(home) + ".bak")

    def load(self):
        return read_json(self.registry) if self.registry.exists() else None

    def save(self, reg):
        write_text(self.registry, json.dumps(reg, indent=2, sort_keys=True, ensure_ascii=False) + "\n")


def install_payload(host, release, name, info, dest_rel):
    src = inside(release["tree"], info["source"])
    stage = host.staging / name
    rmtree(stage)
    stage.parent.mkdir(parents=True, exist_ok=True)
    copytree(src, stage)
    got, want = digests(stage), info["files"]
    if got != want:
        bad = sorted((set(got) ^ set(want)) | {k for k in got if k in want and got[k] != want[k]})
        raise DrillError("%s %s %s: payload verification failed (%d file(s) differ, first %s)"
                         % (host.name, name, info["version"], len(bad), bad[0]))
    dest = host.plugins / dest_rel
    rmtree(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    replace_dir(stage, dest)


def gc(host, reg, market):
    base = host.plugins / "cache" / market
    if not base.is_dir():
        return
    for pdir in sorted(base.iterdir()):
        keep = (reg["plugins"].get(pdir.name) or {}).get("version")
        for vdir in sorted(pdir.iterdir()):
            if vdir.name != keep:
                rmtree(vdir)
        if not any(pdir.iterdir()):
            guard(pdir)
            pdir.rmdir()


def apply_release(host, release):
    """Install or move to a release. Transactional: on any failure the home is restored from its backup."""
    want, market = release["hosts"][host.name], release["market"]
    before, had_home = tree_digest(host.home), host.home.exists()
    if host.backup.exists():
        raise DrillError("previous rollback backup still exists")
    if had_home:
        copytree(host.home, host.backup, payload=False)
    reg = host.load() or {"marketplace": market, "release": None, "plugins": {}}
    report = {"installed": [], "kept": [], "removed": []}
    try:
        if reg.get("marketplace") != market:
            raise DrillError("%s: installed from marketplace %r, release is %r" % (host.name, reg.get("marketplace"), market))
        for name in sorted(want):
            info = want[name]
            cur = reg["plugins"].get(name)
            if cur and cur.get("version") == info["version"]:  # version-keyed, like the CLIs
                report["kept"].append(name)
                continue
            dest_rel = "cache/%s/%s/%s" % (market, name, info["version"])
            install_payload(host, release, name, info, dest_rel)
            reg["plugins"][name] = {"version": info["version"], "path": dest_rel, "digest": files_digest(info["files"])}
            host.save(reg)
            report["installed"].append(name)
        for name in sorted(set(reg["plugins"]) - set(want)):
            rmtree(host.plugins / reg["plugins"][name]["path"])
            del reg["plugins"][name]
            host.save(reg)
            report["removed"].append(name)
        gc(host, reg, market)
        rmtree(host.staging)
        reg["release"] = release["version"]
        host.save(reg)
    except Exception as e:
        partial = json.loads(json.dumps(reg))
        try:
            rmtree(host.home)
            if had_home:
                copytree(host.backup, host.home, payload=False)
            restored = tree_digest(host.home) == before
        except Exception as recovery:
            raise UpgradeFailed(sanitize(e) + "; recovery failed: " + sanitize(recovery), partial, False) from e
        if restored:
            rmtree(host.backup)  # kept otherwise, for inspection with --keep
        raise UpgradeFailed(sanitize(e), partial, restored)
    rmtree(host.backup)
    return report


def verify(host, release):
    """The home holds exactly the release: registry, versions, byte-identical payloads, no leftovers."""
    errs, want, market = [], release["hosts"][host.name], release["market"]
    reg = host.load()
    if not reg:
        return ["no registry"]
    if reg.get("release") != release["version"]:
        errs.append("registry release %s, expected %s" % (reg.get("release"), release["version"]))
    if set(reg.get("plugins") or {}) != set(want):
        errs.append("registry plugins differ from the release")
    for name in sorted(want):
        info, r = want[name], (reg.get("plugins") or {}).get(name) or {}
        if r.get("version") != info["version"]:
            errs.append("%s at %s, expected %s" % (name, r.get("version"), info["version"]))
            continue
        d = host.plugins / r.get("path", "")
        if digests(d) != info["files"]:
            errs.append("%s payload differs from the release" % name)
            continue
        man = read_json(d / MANIFEST_DIR[host.name] / "plugin.json")
        if man.get("name") != name or man.get("version") != info["version"]:
            errs.append("%s installed manifest %s@%s" % (name, man.get("name"), man.get("version")))
    base = host.plugins / "cache" / market
    cached = sorted(p.name for p in base.iterdir()) if base.is_dir() else []
    if cached != sorted(want):
        errs.append("cache holds %d plugin folders, release %d" % (len(cached), len(want)))
    multi = [p for p in cached if base.joinpath(p).is_dir() and len(list(base.joinpath(p).iterdir())) != 1]
    if multi:
        errs.append("more than one version folder: " + ", ".join(multi))
    if host.staging.exists() or host.backup.exists():
        errs.append("staging or backup folder left behind")
    return errs


# ---------------------------------------------------------------- drill

class Drill(object):
    def __init__(self, as_json):
        self.as_json, self.checks = as_json, []

    def check(self, name, ok, detail):
        detail = sanitize(detail)
        self.checks.append({"check": name, "ok": bool(ok), "detail": detail})
        if not self.as_json:
            print("[drill] %s %s: %s" % ("PASS" if ok else "FAIL", name, detail))
        return ok


def build(drill, rel, node, sandbox, source, stage, primary):
    """Releases A, B, C. Returns (A, B, C, tail) or None after a FAIL."""
    a_tree = sandbox / "a"
    materialize(source, a_tree)
    rc, out = run_gen_codex(node, a_tree, check=True)
    if not drill.check("build.A.codex-in-sync", rc == 0, "gen_codex.cjs --check: " + out):
        return None
    A = publish(a_tree, "A")
    both = sorted(set(A["hosts"]["claude"]) & set(A["hosts"]["codex"]))
    if primary not in both:
        raise EnvError("--plugin %s must be a plugin on both hosts: %s" % (primary, ", ".join(both)))
    later = [p for p in both if p > primary]
    if not later:
        raise EnvError("--plugin %s is the last plugin in install order; pick an earlier one" % primary)
    tail = later[-1]
    drill.check("build.A.published", True, "%s %s: claude %d plugins, codex %d plugins, %d cross-marketplace deps "
                "(offline, not resolved)" % (A["market"], A["version"], len(A["hosts"]["claude"]),
                                             len(A["hosts"]["codex"]), A["externalDeps"]))

    tags = {"v" + A["version"]}
    base = rel.base_version(A["version"])
    out_rel = [A]
    for label, prev, bumps in (("B", A, [primary]), ("C", None, [primary, tail])):
        prev = prev or out_rel[-1]
        tree = sandbox / label.lower()
        copytree(Path(prev["tree"]), tree, payload=False)
        newv = rel.next_version(stage, base, tags)
        if "v" + newv in tags:
            raise EnvError("stage %s does not produce a new version after %s" % (stage, prev["version"]))
        set_market_version(rel, tree, newv)
        tags.add("v" + newv)
        moved = [bump_plugin(rel, tree, p, label) + (p,) for p in bumps]
        rc, out = run_gen_codex(node, tree, check=False)
        if not drill.check("build.%s.codex-generated" % label, rc == 0, "gen_codex.cjs: " + out):
            return None
        rc, out = run_gen_codex(node, tree, check=True)
        if not drill.check("build.%s.codex-in-sync" % label, rc == 0, "gen_codex.cjs --check: " + out):
            return None
        R = publish(tree, label)
        errs = release_rule(prev, R, "claude", bumps) + release_rule(prev, R, "codex", bumps)
        drill.check("build.%s.release-rule" % label, not errs, "; ".join(errs) or "%s -> %s, bumped %s" % (
            prev["version"], R["version"], ", ".join("%s %s->%s" % (m[3], m[0], m[1]) for m in moved)))
        out_rel.append(R)
    n = tamper(out_rel[2], tail)
    drill.check("build.C.tampered", n > 0, "%d payload file(s) of %s corrupted after publish" % (n, tail))
    return out_rel[0], out_rel[1], out_rel[2], tail


def host_flow(drill, sandbox, host_name, A, B, C, primary, tail):
    h = Host(host_name, sandbox / ("h" + host_name[0] if host_name == "claude" else "hx"))
    p = "%s." % host_name
    try:
        r = apply_release(h, A)
        errs = verify(h, A)
        n_files = sum(len(i["files"]) for i in A["hosts"][host_name].values())
        if not drill.check(p + "fresh-install", not errs and len(r["installed"]) == len(A["hosts"][host_name]),
                           "; ".join(errs[:3]) or "%d plugins, %d files, release %s" % (
                               len(r["installed"]), n_files, A["version"])):
            return
        dig_a = tree_digest(h.home)

        r = apply_release(h, B)
        errs = verify(h, B)
        if not drill.check(p + "update", not errs and r["installed"] == [primary],
                           "; ".join(errs[:3]) or "%s -> %s: reinstalled %s, kept %d" % (
                               A["version"], B["version"], ", ".join(r["installed"]), len(r["kept"]))):
            return
        dig_b = tree_digest(h.home)

        try:
            apply_release(h, C)
            drill.check(p + "failed-upgrade", False, "upgrade to the tampered release %s succeeded" % C["version"])
            return
        except UpgradeFailed as e:
            cver = C["hosts"][host_name][primary]["version"]
            detected = "payload verification failed" in e.msg and (" %s " % tail) in e.msg
            partial = ((e.partial.get("plugins") or {}).get(primary) or {}).get("version") == cver
            drill.check(p + "failed-upgrade", detected and partial,
                        "%s; partial state before restore: %s at %s" % (
                            e.msg, primary, ((e.partial.get("plugins") or {}).get(primary) or {}).get("version")))
            errs = verify(h, B)
            same = tree_digest(h.home) == dig_b
            if not drill.check(p + "auto-rollback", e.restored and same and not errs,
                               "; ".join(errs[:3]) or "home restored to release %s (tree digest %s)" % (
                                   B["version"], "equal" if same else "DIFFERENT")):
                return

        r = apply_release(h, A)
        errs = verify(h, A)
        same = tree_digest(h.home) == dig_a
        drill.check(p + "rollback", not errs and same and r["installed"] == [primary],
                    "; ".join(errs[:3]) or "%s -> %s: reinstalled %s, tree digest %s fresh install" % (
                        B["version"], A["version"], ", ".join(r["installed"]), "equals" if same else "DIFFERS FROM"))
    except (DrillError, UpgradeFailed, OSError) as e:
        drill.check(p + "flow", False, "%s: %s" % (type(e).__name__, e))


def main():
    ap = argparse.ArgumentParser(description="offline acx release drill (install, update, failed upgrade, rollback)")
    ap.add_argument("--source", choices=("worktree", "head"), default="worktree",
                    help="worktree: copy the working tree (default); head: read-only git archive HEAD")
    ap.add_argument("--stage", choices=STAGES, default="dev-beta", help="release.py stage for the B and C versions")
    ap.add_argument("--plugin", default="core", help="plugin bumped in B and C (must exist on both hosts)")
    ap.add_argument("--hosts", default="claude,codex", help="comma list of claude, codex")
    ap.add_argument("--workdir", help="empty or new folder for the sandbox (default: a new temp folder)")
    ap.add_argument("--keep", action="store_true", help="keep the sandbox")
    ap.add_argument("--json", action="store_true", help="print one JSON report")
    a = ap.parse_args()
    hosts = [h.strip() for h in a.hosts.split(",") if h.strip()]
    if not hosts or any(h not in MANIFEST_DIR for h in hosts):
        ap.error("--hosts takes claude and/or codex")

    deny_network()
    drill = Drill(a.json)
    sandbox, code, info = None, 0, {}
    try:
        node = shutil.which("node")
        if not node:
            raise EnvError("node not found on PATH (needed for scripts/gen_codex.cjs)")
        sandbox = make_sandbox(a.workdir)
        os.makedirs(str(sandbox / "home"))
        rel = load_release_module()
        built = build(drill, rel, node, sandbox, a.source, a.stage, a.plugin)
        if built:
            A, B, C, tail = built
            info = {"versions": {"A": A["version"], "B": B["version"], "C": C["version"]},
                    "plugins": {"bumped": a.plugin, "tampered": tail}}
            if not a.json:
                print("[drill] releases A %s, B %s, C %s; bumped %s, tampered %s" % (
                    A["version"], B["version"], C["version"], a.plugin, tail))
            for h in hosts:
                host_flow(drill, sandbox, h, A, B, C, a.plugin, tail)
    except EnvError as e:
        code = 2
        drill.checks.append({"check": "environment", "ok": False, "detail": sanitize(e)})
        if not a.json:
            print("[drill] cannot run: %s" % sanitize(e), file=sys.stderr)
    except DrillError as e:
        drill.check("build", False, str(e))
    finally:
        kept = None
        if sandbox is not None:
            if a.keep:
                kept = str(sandbox)
            else:
                try:
                    rmtree(sandbox)
                except (OSError, EnvError):
                    kept = str(sandbox)
    failed = [c for c in drill.checks if not c["ok"]]
    if code == 0 and failed:
        code = 1
    if a.json:
        print(json.dumps(dict(info, ok=code == 0, source=a.source, stage=a.stage, hosts=hosts,
                              checks=drill.checks, sandbox=kept), indent=1, sort_keys=True, ensure_ascii=False))
    else:
        total = len(drill.checks)
        print("[drill] %s %d/%d checks%s" % ("PASS" if code == 0 else "FAIL", total - len(failed), total,
                                             ("  (sandbox kept: %s)" % kept) if kept else ""))
    return code


if __name__ == "__main__":
    sys.exit(main())
