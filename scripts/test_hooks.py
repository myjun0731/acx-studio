#!/usr/bin/env python
"""Hook test harness (hooktest): runs hook scripts with fake stdin JSON and checks stdout, stderr, exit code and files.

The harness holds no domain checks. It only implements case kinds; what to check lives in the case files each task owns
(scripts/hook_tests/*.jsonl, one JSON object per line). Thresholds live in the case files too: no command-line option
changes a verdict. Zero dependencies (Python stdlib), outside the plugin payloads.

Kinds
  hook   run one hook script (repo-relative or token path) with stdin; expect exit/stdout/stderr/files/tree
  steps  several hook calls and {"mutate": {...}} steps sharing one case directory
  cmd    run an argv without a shell (cwd repo|tmp); expect exit/stdout
  More kinds are loaded from scripts/hooktest_text.py and scripts/hooktest_ext.py when present: each module exposes
  KINDS: dict[str, Callable[[case, ctx], tuple[bool, str]]] and optionally SELF_TEST: list[case] for --self-test.
  A case whose kind is not registered fails with "kind unavailable" (never skipped).

Loader contract (checked by core.contract)
  KINDS[name](case: dict, ctx: dict) -> (passed: bool, failure description: str)
  ctx keys: case_dir, root, home, tmp, repo, env, run_hook (+ helpers: sk, act, subst, snapshot, before, check_hook_expect,
  apply_setup, new_case). run_hook(spec) -> {"exit", "stdout", "stderr"} runs a hook spec without judging it.

Case directory (path determinism)
  Every case gets a fresh <CASE> with root/, home/ and tmp/ side by side. <ROOT> = CLAUDE_PROJECT_DIR = default stdin cwd,
  <HOME> = HOME/USERPROFILE, <TMP> = TMPDIR/TEMP/TMP (so a child's tempfile.gettempdir() is <TMP>). CLAUDE_PLUGIN_ROOT
  defaults to <REPO>/plugins/runguard. Tokens <ROOT> <HOME> <TMP> <REPO> <CASE> <SK> are replaced with real paths
  (regex fields get the escaped path). <VER:name> is the "version" of plugins/<name>/.claude-plugin/plugin.json, so a
  case compares with the manifest instead of a copied literal (an unknown plugin is a harness error).

Sentinel
  A case with "expectFail": true passes only when its comparison really fails; if the comparison passes the case fails
  with "sentinel not tripped". An execution error (a HarnessError, a crashed kind, a pyfunc that raised where it was
  expected to return) is never a trip. A sentinel needs "failRegex": the failure description must match it
  (re.search), so a sentinel cannot be tripped by an unrelated failure; an expectFail case without failRegex is FAIL
  ("sentinel needs failRegex"); a failRegex that does not compile fails its case before it runs (the run goes on)
  and covers no kind. A sentinel whose child process did not run cleanly is FAIL, not a trip, whatever the
  description: a Python traceback on stderr, exit 127 or 9009 (command not found), a shell "not found"/"not
  recognized" message, or a bare "SKIP <reason>" stdout line (a self-skip; add skipWhen for it so it is counted as
  SKIP). The text kinds (grep, ast, dag) read failRegex themselves: there a case with failRegex alone is the sentinel
  form (its comparison must fail with that description); expectFail on a text kind is FAIL. Every case kind used by
  the loaded case files needs at least one valid sentinel among them: a kind without one is reported as a failure
  line ("no sentinel for kind ..."); with --cases it is only a warning unless --strict-sentinels is given.

Known failures (xfail)
  "xfail": "<reason>" marks a known limit. It needs "failRegex": the case is XFAIL only when its comparison fails and
  the failure description matches failRegex (the pinned current behaviour); any other failure is FAIL, and a missing
  failRegex is FAIL. A comparison that passes is XPASS, which fails the run (the limit is gone: drop the xfail).

Skip
  "skipWhen": "<regex>" names the condition under which the case cannot run here (no node, no symlink support, no
  claude CLI). cmd: searched (re.M) in stdout; pyfunc: searched in "raised <Exception>: <message>" when the function
  raised. A match makes the case SKIP: not a pass, listed and counted in the last line. --fail-on-skip turns every
  SKIP into a failure (release stages that must not lose coverage).

Usage
  python scripts/test_hooks.py                       # all cases in scripts/hook_tests/*.jsonl
  python scripts/test_hooks.py -k core -k gate.fp    # id prefixes (repeatable)
  python scripts/test_hooks.py --cases path.jsonl    # another case file (repeatable)
  python scripts/test_hooks.py --list | --list-ids
  python scripts/test_hooks.py --self-test [--kinds core|text|ext|all]
  python scripts/test_hooks.py --fail-on-skip         # a SKIP case counts as a failure
Last line: [hooktest] PASS n/n (xfail k) (skip s) os=<platform> python=<ver>, or [hooktest] FAIL f/n ...; exit 1 on any
failure (FAIL, XPASS, a kind without a sentinel, or SKIP with --fail-on-skip).
"""
import argparse, contextlib, copy, glob, hashlib, importlib, inspect, json, os, platform, re, shutil, subprocess, sys
import tempfile, time, traceback
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = Path(__file__).resolve().parent
CASES_DIR = SCRIPTS / "hook_tests"
EXT_MODULES = ("hooktest_text", "hooktest_ext")
BUNDLES = {
    "core": ("hook", "steps", "cmd"),
    "text": ("grep", "ast", "dag"),
    "ext": ("schema", "pyfunc", "fault", "concurrent", "bench"),
}
TEXT_META_KINDS = frozenset(BUNDLES["text"])  # kinds that implement failRegex themselves (hooktest_text._wrap)
BUNDLE_MODULE = {"core": None, "text": "hooktest_text", "ext": "hooktest_ext"}
HOOK_TIMEOUT = 15      # hook timeout 10 + 5
CMD_TIMEOUT = 120
MARKER_TS = "2026-01-01T00:00:00Z"
SCRUB_ENV = ("CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", "CLAUDE_PLUGIN_ROOT", "CLAUDE_ENV_FILE", "PYTHONPATH",
             "PYTHONSTARTUP")
# Dropped from the environment of hook scripts (run_hook): a hook must see the platform encoding (cp949 on a Korean
# Windows console), as under Claude Code, whatever the shell that started the harness exports (V085). A hook spec
# that needs them sets them in its own "env". cmd/pyfunc drivers keep the caller's values.
HOOK_SCRUB_ENV = ("PYTHONIOENCODING", "PYTHONUTF8")
HOOK_EXPECT_KEYS = {"exit", "stdoutEmpty", "stdoutJson", "stdoutRegex", "stdoutNotContains", "stderrRegex", "files",
                    "actNotContains", "treeDiffOnlyUnder"}
FILE_EXPECT_KEYS = {"lines", "keys", "jsonPath", "sha1Unchanged", "absent", "exists", "globCount"}
CMD_EXPECT_KEYS = {"exit", "stdoutRegex", "stdoutContains", "stdoutNotContains", "stderrRegex"}
TOKENS = ("<ROOT>", "<HOME>", "<TMP>", "<REPO>", "<CASE>", "<SK>")
VER_TOKEN = re.compile(r"<VER:([a-z0-9][a-z0-9-]*)>")


class HarnessError(Exception):
    """Execution error (not a comparison failure): never counts as a tripped sentinel."""


class SkipCase(Exception):
    """The case cannot run in this environment (its skipWhen matched): reported as SKIP, never as PASS."""


_VERSIONS = {}


def plugin_version(name):
    """version of plugins/<name>/.claude-plugin/plugin.json (<VER:name> token); HarnessError when unreadable."""
    if name not in _VERSIONS:
        p = ROOT / "plugins" / name / ".claude-plugin" / "plugin.json"
        try:
            v = json.loads(p.read_text(encoding="utf-8")).get("version")
        except (OSError, ValueError, AttributeError) as e:
            raise HarnessError(f"<VER:{name}>: cannot read plugin.json ({type(e).__name__})")
        if not isinstance(v, str) or not v:
            raise HarnessError(f"<VER:{name}>: plugin.json has no version")
        _VERSIONS[name] = v
    return _VERSIONS[name]


def skip_check(case, text):
    """Raise SkipCase when the case's skipWhen regex is found in text (cmd stdout, pyfunc raise description)."""
    pat = case.get("skipWhen")
    if pat is None:
        return
    if not isinstance(pat, str) or not pat:
        raise HarnessError("skipWhen must be a non-empty regex string")
    m = re.search(pat, text or "", re.M)
    if m:
        raise SkipCase(m.group(0).strip()[:120] or pat)


# ---------------------------------------------------------------- helpers

def session_key(session_id):
    return hashlib.sha1(str(session_id).encode("utf-8")).hexdigest()[:16]


def sha1_file(p):
    try:
        with open(p, "rb") as f:
            return hashlib.sha1(f.read()).hexdigest()
    except OSError:
        return None


def snapshot(base):
    """{posix relative path: sha1} of every file under base (empty when base is missing)."""
    out = {}
    base = str(base)
    for dp, dns, fns in os.walk(base):
        for fn in fns:
            full = os.path.join(dp, fn)
            out[os.path.relpath(full, base).replace(os.sep, "/")] = sha1_file(full)
    return out


def deep_merge(dst, src):
    for k, v in src.items():
        if isinstance(v, dict) and isinstance(dst.get(k), dict):
            deep_merge(dst[k], v)
        else:
            dst[k] = copy.deepcopy(v)
    return dst


def dotget(obj, path):
    cur = obj
    for seg in str(path).split("."):
        if isinstance(cur, list):
            try:
                cur = cur[int(seg)]
            except (ValueError, IndexError):
                raise KeyError(path)
        elif isinstance(cur, dict) and seg in cur:
            cur = cur[seg]
        else:
            raise KeyError(path)
    return cur


def write_file(path, content):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(content, dict) and set(content) == {"json"}:
        text = json.dumps(content["json"], ensure_ascii=False, indent=2) + "\n"
    elif isinstance(content, str):
        text = content
    else:
        raise HarnessError(f"file content must be text or {{\"json\": ...}}: {path.name}")
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(text)


def act_name(env):
    v = (env or {}).get("RUNGUARD_DIR")
    if isinstance(v, str) and re.fullmatch(r"[A-Za-z0-9._-]+", v) and v not in (".", ".."):
        return v
    return ".act"


# ---------------------------------------------------------------- case context

def base_env(case_dir, root, home, tmp):
    env = {k: v for k, v in os.environ.items()
           if k.upper() not in SCRUB_ENV and not k.upper().startswith("RUNGUARD")}
    env.update({
        "HOME": home, "USERPROFILE": home,
        "TMPDIR": tmp, "TEMP": tmp, "TMP": tmp,
        "CLAUDE_PROJECT_DIR": root,
        "CLAUDE_PLUGIN_ROOT": str(ROOT / "plugins" / "runguard"),
        "PYTHONDONTWRITEBYTECODE": "1",
    })
    return env


class Ctx(dict):
    """ctx handed to kinds. A dict (loader contract) with the helpers bound to this case directory."""


def _make_ctx(case_dir, setup, case_env=None):
    root, home, tmp = (os.path.join(case_dir, n) for n in ("root", "home", "tmp"))
    for d in (root, home, tmp):
        os.makedirs(d, exist_ok=True)
    env = base_env(case_dir, root, home, tmp)
    setup = setup or {}
    session = setup.get("session", "s1")
    sk = session_key(session) if session is not None else ""
    ctx = Ctx(case_dir=case_dir, root=root, home=home, tmp=tmp, repo=str(ROOT), env=env, session=session, sk=sk)
    ctx["act"] = os.path.join(root, act_name(case_env))
    values = {"<ROOT>": root, "<HOME>": home, "<TMP>": tmp, "<REPO>": str(ROOT), "<CASE>": case_dir, "<SK>": sk}

    def subst(obj, regex=False):
        if isinstance(obj, str):
            for t in TOKENS:
                if t in obj:
                    obj = obj.replace(t, re.escape(values[t]) if regex else values[t])
            if "<VER:" in obj:
                obj = VER_TOKEN.sub(lambda m: re.escape(plugin_version(m.group(1))) if regex
                                    else plugin_version(m.group(1)), obj)
            return obj
        if isinstance(obj, list):
            return [subst(x, regex) for x in obj]
        if isinstance(obj, dict):
            return {subst(k, regex): subst(v, regex) for k, v in obj.items()}
        return obj

    ctx["subst"] = subst
    ctx["snapshot"] = lambda: snapshot(root)
    ctx["run_hook"] = lambda spec: run_hook(spec, ctx)
    ctx["before"] = lambda expect: before_state(expect, ctx)
    ctx["check_hook_expect"] = lambda expect, result, before: check_hook_expect(expect, result, ctx, before)
    ctx["apply_setup"] = lambda s: apply_setup(s, ctx)
    ctx["new_case"] = new_case
    return ctx


def _path(ctx, rel):
    p = ctx["subst"](rel)
    return p if os.path.isabs(p) else os.path.join(ctx["root"], p)


def apply_setup(setup, ctx):
    setup = setup or {}
    known = {"act", "files", "session", "state", "config", "holdLock", "deadHolder"}
    unknown = set(setup) - known
    if unknown:
        raise HarnessError(f"unknown setup keys: {sorted(unknown)}")
    act = ctx["act"]
    mode = setup.get("act", "absent")
    if mode == "owned":
        write_file(os.path.join(act, "runguard.json"),
                   {"json": {"owner": "runguard", "schemaVersion": 1, "createdAt": MARKER_TS}})
    elif mode == "v99":
        write_file(os.path.join(act, "runguard.json"),
                   {"json": {"owner": "runguard", "schemaVersion": 99, "createdAt": MARKER_TS}})
    elif mode == "foreign":
        write_file(os.path.join(act, "foo.txt"), "foreign\n")
    elif mode != "absent":
        raise HarnessError(f"setup.act must be absent|owned|foreign|v99: {mode!r}")
    for rel, content in (setup.get("files") or {}).items():
        write_file(_path(ctx, rel), ctx["subst"](content))
    if setup.get("config") is not None:
        write_file(os.path.join(act, "config.json"), {"json": setup["config"]})
    if setup.get("state") is not None:
        merge_state(ctx, setup["state"])


def state_path(ctx):
    if not ctx["sk"]:
        raise HarnessError("state needs a session (setup.session is null)")
    return os.path.join(ctx["act"], "sessions", ctx["sk"], "state.json")


def merge_state(ctx, partial):
    p = state_path(ctx)
    cur = {}
    if os.path.exists(p):
        try:
            with open(p, encoding="utf-8") as f:
                cur = json.load(f)
        except Exception:
            cur = {}
    if not isinstance(cur, dict):
        cur = {}
    write_file(p, {"json": deep_merge(cur, ctx["subst"](partial))})


LOCK_HOLDER = r"""
import os, sys, time
p = sys.argv[1]
os.makedirs(os.path.dirname(p), exist_ok=True)
fd = os.open(p, os.O_RDWR | os.O_CREAT | getattr(os, "O_BINARY", 0))
end = time.time() + 10
while True:
    os.lseek(fd, 0, 0)
    try:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        break
    except OSError:
        if time.time() > end:
            sys.exit(3)
        time.sleep(0.02)
print("ready", flush=True)
sys.stdin.read()
"""


def _lock_file(ctx, which):
    if which == "session":
        if not ctx["sk"]:
            raise HarnessError("holdLock/deadHolder 'session' needs setup.session")
        return os.path.join(ctx["act"], "sessions", ctx["sk"], ".lock")
    if which == "global":
        return os.path.join(ctx["act"], ".lock")
    raise HarnessError(f"lock must be session|global: {which!r}")


def start_holder(ctx, which):
    proc = subprocess.Popen([sys.executable, "-c", LOCK_HOLDER, _lock_file(ctx, which)], stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=ctx["env"])
    line = proc.stdout.readline().decode("utf-8", "replace").strip()
    if line != "ready":
        proc.kill()
        proc.wait()
        raise HarnessError(f"lock holder did not start ({which})")
    return proc


def stop_holder(proc):
    try:
        proc.stdin.close()
    except Exception:
        pass
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()


@contextlib.contextmanager
def new_case(case_id, setup=None, env=None):
    """Fresh <CASE> with root, home and tmp, setup applied and lock holders running. Removed on exit.
    env is the case env (its RUNGUARD_DIR names the act directory the setup writes)."""
    base = os.path.realpath(tempfile.gettempdir())
    safe = re.sub(r"[^A-Za-z0-9_.-]", "_", str(case_id))[:40]
    case_dir = os.path.realpath(tempfile.mkdtemp(prefix=f"hooktest-{safe}-", dir=base))
    holder = None
    try:
        ctx = _make_ctx(case_dir, setup, env)
        apply_setup(setup, ctx)
        setup = setup or {}
        if setup.get("deadHolder"):
            dead = start_holder(ctx, setup["deadHolder"])
            dead.kill()
            dead.wait()
        if setup.get("holdLock"):
            holder = start_holder(ctx, setup["holdLock"])
        yield ctx
    finally:
        if holder is not None:
            stop_holder(holder)
        shutil.rmtree(case_dir, ignore_errors=True)


# ---------------------------------------------------------------- process runners

def _env_for(ctx, extra):
    env = dict(ctx["env"])
    for k, v in (ctx["subst"](extra or {})).items():
        if v is None:
            env.pop(k, None)
        else:
            env[k] = str(v)
    return env


def _stdin_bytes(spec, ctx, fill):
    if "stdin" not in spec or spec["stdin"] is None:
        return b""
    data = spec["stdin"]
    if isinstance(data, str):
        return ctx["subst"](data).encode("utf-8")
    data = ctx["subst"](data)
    if fill and isinstance(data, dict):
        data.setdefault("cwd", ctx["root"])
        if ctx.get("session") is not None:
            data.setdefault("session_id", ctx["session"])
    return json.dumps(data, ensure_ascii=False).encode("utf-8")


_RUN_FAULTS = []  # execution faults of the child processes of the current case (reset by run_case)
_FAULT_STDERR = re.compile(r"^Traceback \(most recent call last\):$|: command not found$|"
                           r"is not recognized as an internal or external command|^/bin/sh: .*: not found$", re.M)
_FAULT_SKIP = re.compile(r"^SKIP [\w.-]+[ \t]*$", re.M)


def _note_fault(argv, res):
    """Record why a child did not run cleanly (sentinels never count such a run as a trip, see run_case)."""
    name = Path(argv[1]).name if len(argv) > 1 and argv[0] == sys.executable and not argv[1].startswith("-") \
        else Path(argv[0]).name
    if res["exit"] in (127, 9009):
        _RUN_FAULTS.append(f"{name}: exit {res['exit']} (command not found)")
    m = _FAULT_STDERR.search(res["stderr"])
    if m:
        last = res["stderr"].strip().splitlines()[-1][:160]
        _RUN_FAULTS.append(f"{name}: {m.group(0).strip()} ({last})")
    m = _FAULT_SKIP.search(res["stdout"])
    if m:
        _RUN_FAULTS.append(f"{name}: child skipped itself ({m.group(0).strip()})")


def _run(argv, cwd, env, stdin, timeout):
    try:
        p = subprocess.run(argv, cwd=cwd, env=env, input=stdin, capture_output=True, timeout=timeout, shell=False)
    except subprocess.TimeoutExpired:
        raise HarnessError(f"timeout after {timeout}s: {Path(argv[1]).name if len(argv) > 1 else argv[0]}")
    except OSError as e:
        raise HarnessError(f"cannot run {argv[0]}: {e}")
    # Windows text-mode children write \r\n; normalize so ^...$ patterns behave the same on every OS
    res = {"exit": p.returncode, "stdout": p.stdout.decode("utf-8", "replace").replace("\r\n", "\n"),
           "stderr": p.stderr.decode("utf-8", "replace").replace("\r\n", "\n")}
    _note_fault(argv, res)
    return res


def run_hook(spec, ctx):
    """Run one hook spec (script, args, env, stdin, timeoutSec) in ctx; return {"exit", "stdout", "stderr"}."""
    script = spec.get("script")
    if not isinstance(script, str) or not script:
        raise HarnessError("hook spec needs 'script'")
    script = ctx["subst"](script)
    path = script if os.path.isabs(script) else str(ROOT / script)
    if not os.path.isfile(path):
        raise HarnessError(f"hook script not found: {script}")
    args = [str(a) for a in ctx["subst"](spec.get("args") or [])]
    stdin = _stdin_bytes(spec, ctx, fill=True)
    env = _env_for(ctx, spec.get("env"))
    for k in HOOK_SCRUB_ENV:
        if k not in (spec.get("env") or {}):
            env.pop(k, None)
    return _run([sys.executable, path] + args, ctx["root"], env, stdin, spec.get("timeoutSec", HOOK_TIMEOUT))


# ---------------------------------------------------------------- expectations

def before_state(expect, ctx):
    files = {}
    for rel in ((expect or {}).get("files") or {}):
        files[rel] = sha1_file(_path(ctx, rel))
    return {"tree": snapshot(ctx["root"]), "files": files}


def _check_files(spec, ctx, before, errs):
    for rel, checks in spec.items():
        if not isinstance(checks, dict):
            errs.append(f"files[{rel}] must be an object")
            continue
        unknown = set(checks) - FILE_EXPECT_KEYS
        if unknown:
            errs.append(f"files[{rel}] unknown keys {sorted(unknown)}")
            continue
        p = _path(ctx, rel)
        exists = os.path.isfile(p)
        if "globCount" in checks:
            n = len(glob.glob(p, recursive=True))
            if n != checks["globCount"]:
                errs.append(f"files[{rel}] globCount {n} != {checks['globCount']}")
        if checks.get("absent") is True and os.path.exists(p):
            errs.append(f"files[{rel}] exists, expected absent")
        if checks.get("exists") is True and not exists:
            errs.append(f"files[{rel}] missing")
        if "sha1Unchanged" in checks:
            old, new = (before.get("files") or {}).get(rel), sha1_file(p)
            same = old is not None and old == new
            if checks["sha1Unchanged"] and not same:
                errs.append(f"files[{rel}] changed or missing (sha1)")
            if checks["sha1Unchanged"] is False and same:
                errs.append(f"files[{rel}] unchanged, expected a change")
        need_text = any(k in checks for k in ("lines", "keys", "jsonPath"))
        if not need_text:
            continue
        if not exists:
            errs.append(f"files[{rel}] missing")
            continue
        with open(p, encoding="utf-8", errors="replace") as f:
            text = f.read()
        if "lines" in checks and len(text.splitlines()) != checks["lines"]:
            errs.append(f"files[{rel}] lines {len(text.splitlines())} != {checks['lines']}")
        if "keys" in checks or "jsonPath" in checks:
            try:
                obj = json.loads(text)
            except ValueError:
                errs.append(f"files[{rel}] not JSON")
                continue
            for k in checks.get("keys") or []:
                if not isinstance(obj, dict) or k not in obj:
                    errs.append(f"files[{rel}] key {k!r} missing")
            for dp, want in (checks.get("jsonPath") or {}).items():
                try:
                    got = dotget(obj, dp)
                except KeyError:
                    errs.append(f"files[{rel}] {dp} missing")
                    continue
                if got != ctx["subst"](want):
                    errs.append(f"files[{rel}] {dp} = {got!r}, expected {want!r}")


def _under(rel, prefixes):
    return any(rel == p or rel.startswith(p.rstrip("/") + "/") for p in prefixes)


def check_hook_expect(expect, result, ctx, before):
    """Return the list of failed expectations (empty = pass)."""
    expect = expect or {}
    errs = []
    unknown = set(expect) - HOOK_EXPECT_KEYS
    if unknown:
        return [f"unknown expect keys {sorted(unknown)}"]
    out, err = result["stdout"], result["stderr"]
    if "exit" in expect and result["exit"] != expect["exit"]:
        errs.append(f"exit {result['exit']} != {expect['exit']}")
    if expect.get("stdoutEmpty") is True and out != "":
        errs.append(f"stdout not empty: {out[:200]!r}")
    if expect.get("stdoutEmpty") is False and out == "":
        errs.append("stdout empty")
    if "stdoutJson" in expect:
        try:
            obj = json.loads(out)
        except ValueError:
            obj = None
            errs.append(f"stdout not JSON: {out[:200]!r}")
        if obj is not None:
            for dp, want in expect["stdoutJson"].items():
                try:
                    got = dotget(obj, dp)
                except KeyError:
                    errs.append(f"stdoutJson {dp} missing")
                    continue
                want = ctx["subst"](want)
                if got != want:
                    errs.append(f"stdoutJson {dp} = {got!r}, expected {want!r}")
    if "stdoutRegex" in expect and not re.search(ctx["subst"](expect["stdoutRegex"], regex=True), out, re.M):
        errs.append(f"stdout !~ {expect['stdoutRegex']}: {out[:200]!r}")
    for s in expect.get("stdoutNotContains") or []:
        if ctx["subst"](s) in out:
            errs.append(f"stdout contains {s!r}")
    if "stderrRegex" in expect and not re.search(ctx["subst"](expect["stderrRegex"], regex=True), err, re.M):
        errs.append(f"stderr !~ {expect['stderrRegex']}: {err[:200]!r}")
    if "files" in expect:
        _check_files(expect["files"], ctx, before, errs)
    if expect.get("actNotContains"):
        needles = [ctx["subst"](s).encode("utf-8") for s in expect["actNotContains"]]
        for dp, _, fns in os.walk(ctx["act"]):
            for fn in fns:
                try:
                    with open(os.path.join(dp, fn), "rb") as f:
                        data = f.read()
                except OSError:
                    continue
                for n in needles:
                    if n in data:
                        rel = os.path.relpath(os.path.join(dp, fn), ctx["root"]).replace(os.sep, "/")
                        errs.append(f"{rel} contains {n.decode('utf-8', 'replace')!r}")
    if "treeDiffOnlyUnder" in expect:
        allowed = expect["treeDiffOnlyUnder"]
        allowed = [allowed] if isinstance(allowed, str) else list(allowed or [])
        allowed = [a.replace("\\", "/").strip("/") for a in allowed]
        old, new = before["tree"], snapshot(ctx["root"])
        changed = sorted(k for k in set(old) | set(new) if old.get(k) != new.get(k))
        bad = [k for k in changed if not _under(k, allowed)]
        if bad:
            errs.append(f"tree changed outside {allowed or '(nothing allowed)'}: {bad[:5]}")
    return errs


# ---------------------------------------------------------------- core kinds

def kind_hook(case, ctx):
    expect = case.get("expect") or {}
    before = before_state(expect, ctx)
    result = run_hook(case, ctx)
    errs = check_hook_expect(expect, result, ctx, before)
    return (not errs, "; ".join(errs))


def kind_steps(case, ctx):
    steps = case.get("steps")
    if not isinstance(steps, list) or not steps:
        raise HarnessError("steps needs a non-empty 'steps' list")
    final = case.get("expect") or {}
    first = before_state(final, ctx)
    last = None
    errs = []
    for i, st in enumerate(steps, 1):
        if not isinstance(st, dict):
            raise HarnessError(f"step {i} must be an object")
        if "mutate" in st:
            mut = st["mutate"] or {}
            unknown = set(mut) - {"state", "files"}
            if unknown:
                raise HarnessError(f"step {i} unknown mutate keys {sorted(unknown)}")
            if "state" in mut:
                merge_state(ctx, mut["state"])
            for rel, content in (mut.get("files") or {}).items():
                p = _path(ctx, rel)
                if isinstance(content, dict) and set(content) == {"append"}:
                    os.makedirs(os.path.dirname(p), exist_ok=True)
                    with open(p, "a", encoding="utf-8", newline="") as f:
                        f.write(ctx["subst"](content["append"]))
                else:
                    write_file(p, ctx["subst"](content))
            continue
        sexp = st.get("expect") or {}
        before = before_state(sexp, ctx)
        last = run_hook(st, ctx)
        errs += [f"step {i}: {e}" for e in check_hook_expect(sexp, last, ctx, before)]
    if final:
        if last is None:
            raise HarnessError("steps has a final expect but no hook step")
        errs += [f"final: {e}" for e in check_hook_expect(final, last, ctx, first)]
    return (not errs, "; ".join(errs))


def kind_cmd(case, ctx):
    argv = ctx["subst"](case.get("argv"))
    if not isinstance(argv, list) or not argv:
        raise HarnessError("cmd needs a non-empty 'argv' list")
    argv = [str(a) for a in argv]
    if argv[0] in ("python", "python3"):
        argv[0] = sys.executable
    where = case.get("cwd", "repo")
    if where not in ("repo", "tmp"):
        raise HarnessError(f"cmd cwd must be repo|tmp: {where!r}")
    cwd = str(ROOT) if where == "repo" else ctx["tmp"]
    res = _run(argv, cwd, _env_for(ctx, case.get("env")), _stdin_bytes(case, ctx, fill=False),
               case.get("timeoutSec", CMD_TIMEOUT))
    skip_check(case, res["stdout"])
    expect = case.get("expect") or {}
    unknown = set(expect) - CMD_EXPECT_KEYS
    if unknown:
        return (False, f"unknown expect keys {sorted(unknown)}")
    errs = []
    out = res["stdout"]
    if "exit" in expect and res["exit"] != expect["exit"]:
        errs.append(f"exit {res['exit']} != {expect['exit']}")
    if "stdoutRegex" in expect and not re.search(ctx["subst"](expect["stdoutRegex"], regex=True), out, re.M):
        errs.append(f"stdout !~ {expect['stdoutRegex']}: {out[-300:]!r}")
    for s in expect.get("stdoutContains") or []:
        if ctx["subst"](s) not in out:
            errs.append(f"stdout lacks {s!r}")
    for s in expect.get("stdoutNotContains") or []:
        if ctx["subst"](s) in out:
            errs.append(f"stdout contains {s!r}")
    if "stderrRegex" in expect and not re.search(ctx["subst"](expect["stderrRegex"], regex=True), res["stderr"], re.M):
        errs.append(f"stderr !~ {expect['stderrRegex']}")
    if any(e.startswith(("stdout lacks ", "stdout contains ")) for e in errs) and \
            not any(e.startswith("stdout !~ ") for e in errs):
        errs.append(f"stdout: {out[-300:]!r}")  # what the run printed, so a failRegex can pin it
    if errs and res["stderr"].strip():
        errs.append(f"stderr: {res['stderr'].strip()[-300:]!r}")
    return (not errs, "; ".join(errs))


KINDS = {"hook": kind_hook, "steps": kind_steps, "cmd": kind_cmd}
LOADED = {}


def load_kinds():
    """Import hooktest_text / hooktest_ext when present and register their KINDS."""
    if str(SCRIPTS) not in sys.path:
        sys.path.insert(0, str(SCRIPTS))
    for name in EXT_MODULES:
        if name in LOADED or not (SCRIPTS / f"{name}.py").exists():
            continue
        try:
            mod = importlib.import_module(name)
        except Exception as e:
            print(f"[hooktest] WARN cannot load {name}: {type(e).__name__}: {e}", file=sys.stderr)
            continue
        kinds = getattr(mod, "KINDS", None)
        if not isinstance(kinds, dict):
            print(f"[hooktest] WARN {name} has no KINDS dict", file=sys.stderr)
            continue
        LOADED[name] = mod
        for k, fn in kinds.items():
            if k in ("hook", "steps", "cmd"):
                print(f"[hooktest] WARN {name} cannot override core kind {k}", file=sys.stderr)
                continue
            if callable(fn):
                KINDS[k] = fn


# ---------------------------------------------------------------- running cases

def _is_skip(e):
    """SkipCase from this module or the same-named class of an extension module loaded without the core."""
    return isinstance(e, SkipCase) or type(e).__name__ == "SkipCase"


def _fail_regex(case):
    """The case's failRegex (None when absent). A non-string, empty or uncompilable value is a HarnessError, so a typo
    fails that one case (before it runs) instead of raising out of run_case and stopping the whole run."""
    pat = case.get("failRegex")
    if pat is not None and (not isinstance(pat, str) or not pat):
        raise HarnessError("failRegex must be a non-empty regex string")
    if pat is not None:
        try:
            re.compile(pat)
        except re.error as e:
            raise HarnessError(f"failRegex {pat!r} does not compile: {e}")
    return pat


def _valid_regex(pat):
    if not isinstance(pat, str) or not pat:
        return False
    try:
        re.compile(pat)
    except re.error:
        return False
    return True


def run_case(case):
    """Return (status, message). status: PASS, FAIL, XFAIL, XPASS, SKIP (XPASS fails the run, see run_all)."""
    kind = case.get("kind")
    fn = KINDS.get(kind)
    xfail = case.get("xfail")
    sentinel = case.get("expectFail") is True
    if fn is None:
        return ("FAIL", f"kind unavailable: {kind}")
    _RUN_FAULTS.clear()
    try:
        if kind in TEXT_META_KINDS:
            if "failRegex" in case and (xfail or sentinel):
                return ("FAIL", f"{kind} reads failRegex itself: use failRegex alone, without xfail or expectFail")
            if sentinel:
                return ("FAIL", f"{kind} sentinel form is failRegex alone: replace expectFail with failRegex")
            if xfail:
                return ("FAIL", f"xfail is not available for the {kind} kind (pin the failure with failRegex)")
            pat = None
        else:
            pat = _fail_regex(case)
        if xfail and pat is None:
            return ("FAIL", "xfail needs failRegex (the expected failure description)")
        if sentinel and pat is None:
            return ("FAIL", "sentinel needs failRegex (the expected failure description)")
        with new_case(case.get("id", "case"), case.get("setup"), case.get("env")) as ctx:
            ok, msg = fn(case, ctx)
    except HarnessError as e:
        return ("FAIL", f"error: {e}")
    except Exception as e:
        if _is_skip(e):
            return ("SKIP", str(e))
        tb = traceback.extract_tb(e.__traceback__)[-1]
        return ("FAIL", f"error: {type(e).__name__}: {e} ({Path(tb.filename).name}:{tb.lineno})")
    if not isinstance(ok, bool) or not isinstance(msg, str):
        return ("FAIL", f"kind {kind} broke the contract (must return (bool, str))")
    if sentinel:
        if ok:
            return ("FAIL", "sentinel not tripped")
        if _RUN_FAULTS:
            return ("FAIL", f"sentinel did not run cleanly (not a trip): {'; '.join(_RUN_FAULTS[:3])}")
        if pat is not None and not re.search(pat, msg):
            return ("FAIL", f"sentinel tripped by another failure (failRegex {pat!r}): {msg}")
        return ("PASS", f"sentinel tripped: {msg}")
    if ok:
        return ("XPASS", str(xfail)) if xfail else ("PASS", "")
    if not xfail:
        return ("FAIL", msg)
    if not re.search(pat, msg):
        return ("FAIL", f"xfail case failed another way (failRegex {pat!r}): {msg}")
    return ("XFAIL", f"{xfail}: {msg}")


def load_cases(files):
    cases, seen, errors = [], {}, []
    for f in files:
        try:
            lines = Path(f).read_text(encoding="utf-8").splitlines()
        except OSError as e:
            errors.append(f"{f}: {e}")
            continue
        for n, line in enumerate(lines, 1):
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            where = f"{Path(f).name}:{n}"
            try:
                c = json.loads(s)
            except ValueError as e:
                errors.append(f"{where}: bad JSON ({e})")
                continue
            if not isinstance(c, dict) or not isinstance(c.get("id"), str) or not isinstance(c.get("kind"), str):
                errors.append(f"{where}: case needs string 'id' and 'kind'")
                continue
            if c["id"] in seen:
                errors.append(f"{where}: duplicate id {c['id']} (first at {seen[c['id']]})")
                continue
            seen[c["id"]] = where
            cases.append(c)
    return cases, errors


def select(cases, prefixes):
    if not prefixes:
        return cases
    return [c for c in cases if any(c["id"].startswith(p) for p in prefixes)]


def tail():
    return f"os={sys.platform} python={platform.python_version()}"


def kinds_without_sentinel(cases):
    """Case kinds used by cases that no valid sentinel of the same kind covers (sorted). A sentinel is an
    "expectFail": true case with failRegex, or for the text kinds a case with failRegex alone (they invert the
    comparison themselves). A failRegex that is empty or does not compile covers nothing."""
    used = {c.get("kind") for c in cases}
    covered = {c.get("kind") for c in cases if _valid_regex(c.get("failRegex")) and (
        (c.get("kind") in TEXT_META_KINDS and c.get("expectFail") is not True)
        or (c.get("kind") not in TEXT_META_KINDS and c.get("expectFail") is True))}
    return sorted(k for k in used - covered if isinstance(k, str))


def run_all(cases, fail_on_skip=False, unsentineled=()):
    fails = xfails = skips = 0
    for k in unsentineled:
        fails += 1
        print(f"FAIL  [sentinel] no sentinel for kind {k}: add an \"expectFail\": true case with failRegex of this kind")
    for c in cases:
        t0 = time.time()
        status, msg = run_case(c)
        ms = int((time.time() - t0) * 1000)
        if status in ("FAIL", "XPASS") or (status == "SKIP" and fail_on_skip):
            fails += 1
        if status == "XFAIL":
            xfails += 1
        if status == "SKIP":
            skips += 1
        line = f"{status:5} {c['id']} ({ms}ms)"
        if status == "XPASS":
            line += f": xfail case passed, the known limit is gone (drop the xfail): {msg}"
        elif msg and status != "PASS":
            line += f": {msg}"
        print(line)
    n = len(cases)
    if not n:
        print(f"[hooktest] FAIL 0/0 no cases selected {tail()}")
        return 1
    if fails:
        print(f"[hooktest] FAIL {fails}/{n} (xfail {xfails}) (skip {skips}) {tail()}")
        return 1
    print(f"[hooktest] PASS {n}/{n} (xfail {xfails}) (skip {skips}) {tail()}")
    return 0


# ---------------------------------------------------------------- self-test

FIXTURE = r"""import sys, json, os, tempfile
d = json.loads(sys.stdin.read() or "{}")
r = {"tmp": tempfile.gettempdir(), "home": os.path.expanduser("~"), "cwd": os.getcwd(),
     "pd": os.environ.get("CLAUDE_PROJECT_DIR"), "sid": d.get("session_id"), "argv": sys.argv[1:]}
if d.get("write"):
    with open(d["write"], "w") as f:
        f.write("x")
if d.get("lock"):
    fd = os.open(d["lock"], os.O_RDWR | os.O_CREAT | getattr(os, "O_BINARY", 0))
    os.lseek(fd, 0, 0)
    try:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
            os.lseek(fd, 0, 0)
            msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(fd, fcntl.LOCK_UN)
        r["locked"] = True
    except OSError:
        r["locked"] = False
    os.close(fd)
print(json.dumps(r))
sys.exit(int(d.get("code", 0)))
"""
_FX = {"files": {"fx.py": FIXTURE}}
_ENV_OK = {"tmp": "<TMP>", "home": "<HOME>", "cwd": "<ROOT>", "pd": "<ROOT>", "sid": "s1"}
_LOCK = "<ROOT>/.act/sessions/<SK>/.lock"

# selfExpect: PASS (must pass), FAIL (comparison must fail), FAIL:<text> (must fail with that text)
CORE_SELF_TEST = [
    {"id": "self.hook.env", "kind": "hook", "setup": _FX, "script": "<ROOT>/fx.py", "args": ["a"], "stdin": {},
     "expect": {"exit": 0, "stdoutJson": dict(_ENV_OK, **{"argv.0": "a"}),
                "files": {"fx.py": {"exists": True, "sha1Unchanged": True}}, "treeDiffOnlyUnder": []}},
    {"id": "self.hook.mustfail", "kind": "hook", "setup": _FX, "script": "<ROOT>/fx.py", "stdin": {},
     "expect": {"exit": 1}, "selfExpect": "FAIL"},
    {"id": "self.hook.treediff", "kind": "hook", "setup": _FX, "script": "<ROOT>/fx.py", "stdin": {"write": "out.txt"},
     "expect": {"exit": 0, "treeDiffOnlyUnder": []}, "selfExpect": "FAIL"},
    {"id": "self.hook.holdlock", "kind": "hook",
     "setup": dict(_FX, act="owned", holdLock="session"), "script": "<ROOT>/fx.py", "stdin": {"lock": _LOCK},
     "expect": {"exit": 0, "stdoutJson": {"locked": False}}},
    {"id": "self.hook.deadholder", "kind": "hook",
     "setup": dict(_FX, act="owned", deadHolder="session"), "script": "<ROOT>/fx.py", "stdin": {"lock": _LOCK},
     "expect": {"exit": 0, "stdoutJson": {"locked": True}}},
    {"id": "self.hook.nosession", "kind": "hook", "setup": dict(_FX, session=None), "script": "<ROOT>/fx.py",
     "stdin": {}, "expect": {"exit": 0, "stdoutJson": {"sid": None}}},
    {"id": "self.steps.ok", "kind": "steps", "setup": dict(_FX, act="owned", state={"meta": {"a": 1}}),
     "steps": [
         {"script": "<ROOT>/fx.py", "stdin": {"write": "out.txt"},
          "expect": {"exit": 0, "files": {"out.txt": {"exists": True}}, "treeDiffOnlyUnder": "out.txt"}},
         {"mutate": {"state": {"meta": {"b": 2}}, "files": {"log.txt": {"append": "x\ny\n"}}}},
         {"script": "<ROOT>/fx.py", "stdin": {"code": 0}, "expect": {"exit": 0}}],
     "expect": {"exit": 0, "files": {".act/sessions/<SK>/state.json": {"jsonPath": {"meta.a": 1, "meta.b": 2}},
                                     "log.txt": {"lines": 2}, ".act/runguard.json": {"sha1Unchanged": True}},
                "treeDiffOnlyUnder": ["out.txt", "log.txt", ".act/sessions"]}},
    {"id": "self.steps.mustfail", "kind": "steps", "setup": _FX,
     "steps": [{"script": "<ROOT>/fx.py", "stdin": {}}],
     "expect": {"files": {"missing.txt": {"exists": True}}}, "selfExpect": "FAIL"},
    {"id": "self.cmd.ok", "kind": "cmd", "argv": ["python", "-c", "import sys; print('hi ' + sys.stdin.read())"],
     "stdin": "there", "expect": {"exit": 0, "stdoutContains": ["hi there"], "stdoutRegex": "^hi"}},
    {"id": "self.cmd.tmp", "kind": "cmd", "cwd": "tmp",
     "argv": ["python", "-c", "import os, tempfile; print(os.getcwd() == tempfile.gettempdir())"],
     "expect": {"exit": 0, "stdoutRegex": "^True$"}},
    {"id": "self.cmd.mustfail", "kind": "cmd", "argv": ["python", "-c", "pass"], "expect": {"exit": 3},
     "selfExpect": "FAIL"},
    {"id": "self.kind.unknown", "kind": "nosuchkind", "selfExpect": "FAIL:kind unavailable"},
    {"id": "self.sentinel.tripped", "kind": "cmd", "argv": ["python", "-c", "pass"], "expect": {"exit": 1},
     "expectFail": True, "failRegex": "^exit 0 != 1$"},
    {"id": "self.sentinel.nottripped", "kind": "cmd", "argv": ["python", "-c", "pass"], "expect": {"exit": 0},
     "expectFail": True, "failRegex": "exit", "selfExpect": "FAIL:sentinel not tripped"},
    {"id": "self.sentinel.noregex", "kind": "cmd", "argv": ["python", "-c", "pass"], "expect": {"exit": 1},
     "expectFail": True, "selfExpect": "FAIL:sentinel needs failRegex"},
    {"id": "self.sentinel.crashed", "kind": "cmd", "argv": ["python", "-c", "raise SystemError('x')"],
     "expect": {"exit": 0}, "expectFail": True, "failRegex": "exit", "selfExpect": "FAIL:did not run cleanly"},
    {"id": "self.sentinel.selfskip", "kind": "cmd", "argv": ["python", "-c", "print('SKIP node-missing')"],
     "expect": {"stdoutRegex": "^ok$"}, "expectFail": True, "failRegex": "stdout", "selfExpect": "FAIL:did not run cleanly"},
    {"id": "self.expect.unknownkey", "kind": "cmd", "argv": ["python", "-c", "pass"], "expect": {"exitt": 0},
     "selfExpect": "FAIL:unknown expect keys"},
]


def _dirs_check():
    """root, home and tmp are separate existing directories directly under <CASE>."""
    with new_case("self.dirs") as ctx:
        dirs = [ctx["root"], ctx["home"], ctx["tmp"]]
        ok = (len(set(dirs)) == 3 and all(os.path.isdir(d) for d in dirs)
              and all(os.path.dirname(d) == ctx["case_dir"] for d in dirs)
              and ctx["env"]["CLAUDE_PROJECT_DIR"] == ctx["root"] and ctx["env"]["TEMP"] == ctx["tmp"])
        return ok


def self_test(bundle):
    load_kinds()
    names = list(BUNDLES) if bundle == "all" else [bundle]
    kinds_all, problems = [], []
    for b in names:
        kinds = BUNDLES[b]
        kinds_all += kinds
        missing = [k for k in kinds if k not in KINDS]
        if missing:
            problems.append(f"kind unavailable: {','.join(missing)}")
            continue
        if b == "core":
            cases = CORE_SELF_TEST
            if not _dirs_check():
                problems.append("case directory layout (root, home and tmp) wrong")
        else:
            cases = list(getattr(LOADED.get(BUNDLE_MODULE[b]), "SELF_TEST", None) or [])
        for k in kinds:
            mine = [c for c in cases if c.get("kind") == k]
            if not any(c.get("selfExpect", "PASS") == "PASS" for c in mine) or \
                    not any(str(c.get("selfExpect", "")).startswith("FAIL") for c in mine):
                problems.append(f"{k}: needs a passing and a must-fail self-test case")
        for c in cases:
            want = c.get("selfExpect", "PASS")
            case = {k: v for k, v in c.items() if k != "selfExpect"}
            status, msg = run_case(case)
            good = (status == "PASS") if want == "PASS" else (
                status == "FAIL" and (want == "FAIL" or want[5:] in msg))
            print(f"{'ok' if good else 'BAD':3} {c['id']} -> {status}{': ' + msg if msg else ''}")
            if not good:
                problems.append(f"{c['id']} expected {want}, got {status}")
    if problems:
        for p in problems:
            print(f"  - {p}")
        print(f"[hooktest self-test] FAIL {problems[0]}")
        return 1
    print(f"[hooktest self-test] PASS kinds={','.join(kinds_all)}")
    return 0


# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(description="hook test harness")
    ap.add_argument("-k", action="append", default=[], metavar="PREFIX", help="case id prefix (repeatable)")
    ap.add_argument("--cases", action="append", default=[], metavar="FILE", help="case file (repeatable)")
    ap.add_argument("--suite", choices=["all","studio","historical"], default="all",
                    help="default all preserves the complete corpus. Studio excludes only listed retired ACT contracts.")
    ap.add_argument("--list", action="store_true", help="case count per group")
    ap.add_argument("--list-ids", action="store_true", help="every case id")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--kinds", choices=["core", "text", "ext", "all"], default="all")
    ap.add_argument("--fail-on-skip", action="store_true", help="a SKIP case counts as a failure")
    ap.add_argument("--strict-sentinels", action="store_true",
                    help="with --cases, a kind without a sentinel fails the run (always on for the default files)")
    a = ap.parse_args()
    if a.self_test:
        sys.exit(self_test(a.kinds))
    files = a.cases or sorted(glob.glob(str(CASES_DIR / "*.jsonl")))
    cases, errors = load_cases(files)
    if errors:
        for e in errors:
            print(f"[hooktest] ERROR {e}")
        sys.exit(2)
    if a.suite != "all":
        history = json.loads((CASES_DIR / "historical.json").read_text(encoding="utf-8"))
        retired = {key for ids in history.values() for key in ids}
        if not a.cases and (retired - {c["id"] for c in cases} or len(retired) != sum(map(len, history.values()))):
            ap.error("historical inventory contains unknown or duplicate case IDs")
        cases = [c for c in cases if (c["id"] in retired) == (a.suite == "historical")]
        print(f"[hooktest] suite={a.suite} historical inventory={len(retired)}; see scripts/hook_tests/historical.json", file=sys.stderr)
    bare = kinds_without_sentinel(cases)
    if bare and a.cases and not a.strict_sentinels:
        print(f"[hooktest] WARN no sentinel for kind {','.join(bare)} in the given case files", file=sys.stderr)
        bare = []
    cases = select(cases, a.k)
    if a.list_ids:
        for c in cases:
            print(c["id"])
        sys.exit(0)
    if a.list:
        groups = {}
        for c in cases:
            g = c["id"].split(".", 1)[0]
            groups[g] = groups.get(g, 0) + 1
        for g, n in groups.items():
            print(f"{g} {n}")
        print(f"[hooktest] groups={len(groups)} cases={len(cases)}")
        sys.exit(0)
    load_kinds()
    sys.exit(run_all(cases, a.fail_on_skip, bare))


if __name__ == "__main__":
    main()
