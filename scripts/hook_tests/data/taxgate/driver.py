"""Fixture driver for the tax.gate.* cases (TC-30, TC-31, TC-08): scripts/tax_gate.py against a throwaway git repository.

Usage: python driver.py MODE WORKDIR
  MODE   order | fail | warn14 | revert | passcount | cfgdir | cfgfault
  WORKDIR  an empty scratch directory (the case's <TMP>); the git repository, fake checks, steps files and the ledger
           are all created under it. Nothing outside WORKDIR is written.

Every fake check is one call of this file's `check` sub-command: it appends its label to WORKDIR/calls.log, prints the
given text and exits with the given code. The `probe` sub-command (probe LOG LABEL [TEXT]) instead appends
`LABEL<TAB>VALUE<TAB>EXISTS<TAB>COUNT` for the CLAUDE_CONFIG_DIR it was started with and, for validate labels, leaves a
file and a read-only file in that folder, so a case can see which config dir the CLI would have used. Prints `<mode> ok` and exits 0 when every assertion holds, otherwise prints
`DRIVER-FAIL <reason>` lines and exits 1. Standard library only.
"""
import contextlib
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile

HERE = os.path.abspath(__file__)
REPO = os.path.abspath(os.path.join(os.path.dirname(HERE), "..", "..", "..", ".."))
GATE = os.path.join(REPO, "scripts", "tax_gate.py")
SKILLS_OK = "[skillcheck] ERROR 0 · WARN 14 · total 14"
SKILLS_15 = "[skillcheck] ERROR 0 · WARN 15 · total 15"
ORDER = ["validate.root", "validate.plugin", "refs", "skills", "neutral", "taxonomy.verify", "taxonomy.meta", "gen",
         "harness"]

FAILS = []


def expect(cond, why):
    if not cond:
        FAILS.append(why)
        print("DRIVER-FAIL " + why)


def sub_check(argv):
    """check LOG LABEL CODE [TEXT]"""
    log, label, code = argv[0], argv[1], int(argv[2])
    with open(log, "a", encoding="utf-8", newline="\n") as f:
        f.write(label + "\n")
    if len(argv) > 3:
        sys.stdout.buffer.write((argv[3] + "\n").encode("utf-8"))
    return code


def sub_probe(argv):
    """probe LOG LABEL [TEXT]: record this process's CLAUDE_CONFIG_DIR, then (validate labels) leave files in it."""
    log, label = argv[0], argv[1]
    value = os.environ.get("CLAUDE_CONFIG_DIR") or ""
    exists = bool(value) and os.path.isdir(value)
    count = len(os.listdir(value)) if exists else 0
    with open(log, "a", encoding="utf-8", newline="\n") as f:
        f.write("\t".join([label, value or "-", "1" if exists else "0", str(count)]) + "\n")
    if exists and label.startswith("validate"):
        write(os.path.join(value, "probe-%s.txt" % label), label + "\n")
        ro = os.path.join(value, "sub", "ro.txt")
        if not os.path.exists(ro):           # the second validate probe finds it already read-only
            write(ro, "ro\n")
            os.chmod(ro, stat.S_IREAD)
    if len(argv) > 2:
        sys.stdout.buffer.write((argv[2] + "\n").encode("utf-8"))
    return 0


def git(repo, *args):
    p = subprocess.run(["git"] + list(args), cwd=repo, capture_output=True)
    if p.returncode != 0:
        raise SystemExit("DRIVER-FAIL git %s: %s" % (" ".join(args), p.stderr.decode("utf-8", "replace").strip()))
    return p.stdout.decode("utf-8", "replace").strip()


def make_repo(work):
    repo = os.path.join(work, "repo")
    os.makedirs(repo)
    git(repo, "init", "-q")
    for k, v in (("user.name", "fixture"), ("user.email", "fixture@example.invalid"), ("commit.gpgsign", "false"),
                 ("core.autocrlf", "false")):
        git(repo, "config", k, v)
    write(os.path.join(repo, "a.txt"), "one\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "base")
    return repo


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def steps_file(work, name, codes=None, texts=None, probes=()):
    """{step: [[argv], ...]} with one fake check per label of ORDER.

    A label in probes and not in codes runs the probe sub-command instead (log: probe_log of this steps file); a
    label in both is the check that exits with the given code (codes win)."""
    codes, texts = codes or {}, texts or {}
    log = os.path.join(work, "calls.log")
    path = os.path.join(work, name)
    plog = probe_log(path)
    table = {}
    for label in ORDER:
        step = label.split(".")[0]
        if label in probes and label not in codes:
            argv = ["{python}", HERE, "probe", plog, label]
        else:
            argv = ["{python}", HERE, "check", log, label, str(codes.get(label, 0))]
        if label in texts:
            argv.append(texts[label])
        table.setdefault(step, []).append(argv)
    write(path, json.dumps(table, indent=2))
    return path


def probe_log(sf):
    """The probe log of a steps file: <steps file without its extension>.probe.log."""
    return os.path.splitext(sf)[0] + ".probe.log"


def read_probe(path):
    """{label: [(value, exists, count), ...]} from a probe log; {} when there is none."""
    out = {}
    if not os.path.exists(path):
        return out
    with open(path, encoding="utf-8", newline="") as f:
        lines = f.read().split("\n")
    for line in lines[:-1] if lines and lines[-1] == "" else lines:
        parts = line.split("\t")
        if len(parts) != 4 or not parts[2].isdigit() or not parts[3].isdigit():
            expect(False, "probe log malformed: %r" % line)
            continue
        out.setdefault(parts[0], []).append((parts[1], int(parts[2]), int(parts[3])))
    return out


def norm(p):
    """Comparable form of a path: real path (8.3 short names expanded on Windows), case-folded where the OS does."""
    return os.path.normcase(os.path.realpath(p))


def snapshot(d):
    """Sorted [(relative path, bytes)] of every file under d."""
    items = []
    for root, _dirs, files in os.walk(d):
        for fname in files:
            full = os.path.join(root, fname)
            with open(full, "rb") as f:
                items.append((os.path.relpath(full, d).replace(os.sep, "/"), f.read()))
    return sorted(items)


def make_sentinel(work):
    """<work>/usercfg/keep.txt standing in for the caller's config dir; returns the folder."""
    user = os.path.join(work, "usercfg")
    write(os.path.join(user, "keep.txt"), "keep\n")
    return user


def force_rmtree(p):
    """shutil.rmtree that also removes read-only files. shutil.rmtree is looked up at call time, so call this only
    after any patch of it has been undone."""
    def retry(func, q, _exc):
        try:
            os.chmod(q, 0o700)
            func(q)
        except OSError:
            pass
    if not os.path.isdir(p):
        return
    if sys.version_info >= (3, 12):
        shutil.rmtree(p, onexc=retry)
    else:
        shutil.rmtree(p, onerror=retry)


def default_texts(harness_pass=5):
    return {"skills": SKILLS_OK, "harness": "[hooktest] PASS %d/%d (xfail 0) os=x" % (harness_pass, harness_pass)}


def run_gate(repo, work, *args, env=None):
    argv = [sys.executable, GATE, "--repo", repo, "--ledger", os.path.join(work, "ledger")] + list(args)
    p = subprocess.run(argv, capture_output=True,
                       env=dict(os.environ if env is None else env, PYTHONIOENCODING="utf-8"))
    out = p.stdout.decode("utf-8", "replace") + p.stderr.decode("utf-8", "replace")
    sys.stdout.write(out)
    return p.returncode, out


def calls(work):
    path = os.path.join(work, "calls.log")
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        lines = f.read().splitlines()
    os.unlink(path)
    return lines


def record(work, name):
    with open(os.path.join(work, "ledger", name), encoding="utf-8") as f:
        return json.load(f)


def gate_commit(repo, work, bundle, change, harness_pass=5):
    """Change a file, run a passing gate for bundle, return the new HEAD."""
    write(os.path.join(repo, "a.txt"), change)
    sf = steps_file(work, "steps-%s.json" % bundle, texts=default_texts(harness_pass))
    code, _ = run_gate(repo, work, "--bundle", bundle, "--base", "HEAD", "--steps-file", sf)
    expect(code == 0, "gate %s exit %s != 0" % (bundle, code))
    calls(work)
    return git(repo, "rev-parse", "HEAD")


def mode_order(work):
    repo = make_repo(work)
    base = git(repo, "rev-parse", "HEAD")
    write(os.path.join(repo, "a.txt"), "two\n")
    sf = steps_file(work, "steps.json", texts=default_texts())
    code, out = run_gate(repo, work, "--bundle", "B0", "--base", "HEAD", "--steps-file", sf)
    expect(code == 0, "exit %s != 0" % code)
    seen = calls(work)
    expect(seen == ORDER, "call order %s != %s" % (seen, ORDER))
    rec = record(work, "B0.gate.json")
    expect([s["no"] for s in rec["steps"]] == [1, 2, 3, 4, 5, 6, 7], "recorded step numbers %s"
           % [s["no"] for s in rec["steps"]])
    expect(rec["passed"] is True and rec["commit"], "gate.json passed/commit %s/%s" % (rec["passed"], rec["commit"]))
    head = git(repo, "rev-parse", "HEAD")
    expect(git(repo, "rev-list", "--count", "%s..HEAD" % base) == "1", "not exactly one new commit")
    expect(rec["commit"] == head, "gate.json commit is not HEAD")
    msg = git(repo, "log", "-1", "--format=%B")
    expect("Taxonomy-Bundle: B0" in msg.splitlines(), "commit lacks the Taxonomy-Bundle trailer")
    expect(git(repo, "status", "--porcelain") == "", "tree not clean after the commit")
    expect(rec["harness"]["pass"] == 5, "harness.pass %s != 5" % rec["harness"]["pass"])
    print("order calls=%s" % ",".join(seen))


def mode_fail(work):
    repo = make_repo(work)
    base = git(repo, "rev-parse", "HEAD")
    write(os.path.join(repo, "a.txt"), "two\n")
    sf = steps_file(work, "steps.json", codes={"skills": 1}, texts=default_texts())
    code, out = run_gate(repo, work, "--bundle", "B0", "--base", "HEAD", "--steps-file", sf)
    expect(code == 1, "exit %s != 1" % code)
    seen = calls(work)
    expect(seen == ORDER[:4], "calls %s != %s" % (seen, ORDER[:4]))
    expect(git(repo, "rev-parse", "HEAD") == base, "a commit was made")
    rec = record(work, "B0.gate.json")
    expect(rec["passed"] is False and rec["commit"] is None, "gate.json passed/commit %s/%s"
           % (rec["passed"], rec["commit"]))
    skipped = [s["step"] for s in rec["steps"] if s.get("skipped")]
    expect(skipped == ["neutral", "taxonomy", "gen", "harness"], "skipped steps %s" % skipped)
    expect(not os.path.exists(os.path.join(repo, "docs", "taxonomy", "stage.json")), "stage.json not restored")
    expect("passed=false commit=none" in out, "summary line lacks passed=false commit=none")


def mode_warn14(work):
    repo = make_repo(work)
    base = git(repo, "rev-parse", "HEAD")
    write(os.path.join(repo, "a.txt"), "two\n")
    texts = default_texts()
    texts["skills"] = SKILLS_15
    sf = steps_file(work, "steps.json", texts=texts)
    code, out = run_gate(repo, work, "--bundle", "B0", "--base", "HEAD", "--steps-file", sf)
    expect(code == 1, "exit %s != 1" % code)
    rec = record(work, "B0.gate.json")
    sk = next(s for s in rec["steps"] if s["step"] == "skills")
    expect(sk["passed"] is False and sk["warns"] == 15 and sk["exits"] == [0],
           "skills step passed=%s warns=%s exits=%s" % (sk["passed"], sk["warns"], sk["exits"]))
    expect("WARN 15 > 14" in out, "no 'WARN 15 > 14' note")
    expect(git(repo, "rev-parse", "HEAD") == base, "a commit was made")
    calls(work)


def mode_revert(work):
    repo = make_repo(work)
    parent = gate_commit(repo, work, "B0", "two\n")
    target = gate_commit(repo, work, "B1", "three\n")
    sf = steps_file(work, "steps-revert.json", texts=default_texts())
    code, out = run_gate(repo, work, "--bundle", "B1", "--revert-check", target, "--steps-file", sf)
    expect(code == 0, "revert-check exit %s != 0" % code)
    seen = calls(work)
    expect(seen == ORDER[:8], "revert ran %s, want the static checks %s" % (seen, ORDER[:8]))
    rec = record(work, "B1.revert.json")
    expect(rec["treeEqual"] is True and rec["exitDiffs"] == [] and rec["passed"] is True,
           "revert.json treeEqual=%s exitDiffs=%s passed=%s" % (rec["treeEqual"], rec["exitDiffs"], rec["passed"]))
    expect(rec["parent"] == parent and rec["target"] == target, "revert.json parent/target")
    expect(rec["aborted"] is True, "revert not aborted")
    expect(git(repo, "rev-parse", "HEAD") == target, "HEAD moved")
    expect(git(repo, "status", "--porcelain") == "", "tree not clean after git revert --abort")
    expect("mode=revert passed=true tree=equal" in out, "summary line")


def mode_passcount(work):
    repo = make_repo(work)
    gate_commit(repo, work, "B0", "two\n", harness_pass=5)
    gate_commit(repo, work, "B1", "three\n", harness_pass=6)
    before = record(work, "B0.gate.json")["harness"]["pass"]
    after = record(work, "B1.gate.json")["harness"]["pass"]
    expect(isinstance(before, int) and isinstance(after, int), "harness.pass missing (%s, %s)" % (before, after))
    expect(isinstance(before, int) and isinstance(after, int) and before <= after,
           "harness.pass decreased %s -> %s" % (before, after))
    print("passcount before=%s after=%s" % (before, after))


def scenario_fail(work, env):
    """AC-002-2: a gate whose validate fails (exit 1) still removes its temporary config dir."""
    wf = os.path.join(work, "f")
    repo = make_repo(wf)
    write(os.path.join(repo, "a.txt"), "two\n")
    sf = steps_file(wf, "steps-f.json", codes={"validate.plugin": 1}, texts=default_texts(), probes=ORDER)
    code, _ = run_gate(repo, wf, "--bundle", "B0", "--base", "HEAD", "--steps-file", sf, env=env)
    expect(code == 1, "AC-002-2: failing-validate gate exit %s != 1" % code)
    roots = read_probe(probe_log(sf)).get("validate.root", [])
    expect(len(roots) == 1, "AC-002-2: %d validate.root probe lines != 1" % len(roots))
    for v, _, _ in roots:
        expect(v != "-", "AC-002-2: validate.root ran without CLAUDE_CONFIG_DIR")
        expect(v == "-" or not os.path.exists(v), "AC-002-2: temporary config dir left after a failing validate")


def mode_cfgdir(work):
    repo = make_repo(work)
    user = make_sentinel(work)
    before = snapshot(user)
    env = dict(os.environ, CLAUDE_CONFIG_DIR=user)          # TMP/TEMP/TMPDIR pass through unchanged
    runs = []                                                # [(tag, steps file, output)] in run order
    for tag, change in (("B0", "two\n"), ("B1", "three\n")):
        write(os.path.join(repo, "a.txt"), change)
        sf = steps_file(work, "steps-%s.json" % tag, texts=default_texts(), probes=ORDER)
        code, out = run_gate(repo, work, "--bundle", tag, "--base", "HEAD", "--steps-file", sf, env=env)
        expect(code == 0, "AC-001-1: gate %s exit %s != 0" % (tag, code))
        runs.append((tag, sf, out))
    target = git(repo, "rev-parse", "HEAD")
    sf = steps_file(work, "steps-revert.json", texts=default_texts(), probes=ORDER)
    code, out = run_gate(repo, work, "--bundle", "B1", "--revert-check", target, "--steps-file", sf, env=env)
    expect(code == 0, "AC-005-2: revert-check exit %s != 0" % code)
    expect("mode=revert passed=true tree=equal" in out, "AC-005-2: revert summary line lacks "
           "'mode=revert passed=true tree=equal'")
    runs.append(("revert", sf, out))
    logs = {tag: read_probe(probe_log(sf)) for tag, sf, _ in runs}

    nuser, ntmp, nrepo = norm(user), norm(tempfile.gettempdir()), norm(repo)
    roots = []                                               # the validate.root VALUE of each run, in run order
    values = []                                              # every validate VALUE seen (for AC-002-1, AC-006-1)
    for tag, _, _ in runs:
        log = logs[tag]
        lines = {lab: log.get(lab, []) for lab in ("validate.root", "validate.plugin")}
        for lab, got in lines.items():
            expect(len(got) == 1, "AC-001-1: %s has %d %s probe lines != 1" % (tag, len(got), lab))
            for v, _, _ in got:
                expect(v != "-", "AC-001-1: %s %s ran without CLAUDE_CONFIG_DIR" % (tag, lab))
                if v == "-":
                    continue
                values.append(v)
                expect(norm(v) != nuser, "AC-001-1: %s %s used the caller's config dir" % (tag, lab))
                expect(norm(os.path.dirname(v)) == ntmp, "AC-001-2: %s %s parent is not the temp dir" % (tag, lab))
                expect(os.path.basename(v).startswith("tax_gate_cfg_"),
                       "AC-001-2: %s %s basename lacks the tax_gate_cfg_ prefix" % (tag, lab))
                expect(not norm(v).startswith(nrepo + os.sep), "AC-001-2: %s %s is inside the repository" % (tag, lab))
        root, plugin = lines["validate.root"], lines["validate.plugin"]
        if root:
            v, exists, count = root[0]
            expect(exists == 1 and count == 0, "AC-001-3: %s validate.root exists=%s count=%s, want 1/0"
                   % (tag, exists, count))
            roots.append(v)
        if root and plugin:
            expect(plugin[0][0] == root[0][0], "AC-001-4: %s validate.plugin dir differs from validate.root" % tag)
            expect(plugin[0][2] >= 1, "AC-001-4: %s validate.plugin count %s < 1" % (tag, plugin[0][2]))
            expect(plugin[0][2] >= 2, "AC-002-3: %s validate.plugin count %s < 2 (root probe files missing)"
                   % (tag, plugin[0][2]))
        others = [lab for lab in ORDER if not lab.startswith("validate") and not (tag == "revert" and lab == "harness")]
        for lab in others:
            got = log.get(lab, [])
            expect(len(got) == 1, "AC-004-2: %s has %d %s probe lines != 1" % (tag, len(got), lab))
            for v, _, _ in got:
                expect(v != "-" and norm(v) == nuser, "AC-004-2: %s %s did not see the caller's config dir"
                       % (tag, lab))
    expect(len({norm(v) for v in roots if v != "-"}) == 3, "AC-001-5: the three validate runs did not get three "
           "distinct config dirs")

    scenario_fail(work, env)                                 # AC-002-2, separate work dir and log

    for v in values:
        expect(not os.path.exists(v), "AC-002-1: a temporary config dir still exists after the gate")
    texts = [out for _, _, out in runs]
    for name in ("B0.gate.json", "B1.gate.json", "B1.revert.json"):
        path = os.path.join(work, "ledger", name)
        if os.path.exists(path):
            with open(path, encoding="utf-8") as f:
                texts.append(f.read())
        else:
            expect(False, "AC-006-1: ledger %s missing" % name)
    blob = "\n".join(texts)
    expect("tax_gate_cfg_" not in blob, "AC-006-1: ledger or gate output mentions tax_gate_cfg_")
    for v in sorted(set(values)):
        expect(v not in blob and json.dumps(v)[1:-1] not in blob,
               "AC-006-1: ledger or gate output contains a temporary config dir path")
    expect(snapshot(user) == before, "AC-004-1: caller config dir changed")

    vals = [v for tag in ("B0", "B1", "revert") for lab in ("validate.root", "validate.plugin")
            for v, _, _ in logs[tag].get(lab, [])]
    caller = any(v != "-" and norm(v) == nuser for v in vals)
    print("cfgdir seen=%s" % ("caller" if caller else "temp" if vals else "none"))
    force_rmtree(user)


def call_main(gate_mod, args):
    """Run tax_gate.main(args) in this process with stdout and stderr captured together; (rc, text).

    Any exception other than KeyboardInterrupt is a driver failure (rc None); KeyboardInterrupt propagates."""
    buf = io.StringIO()
    rc = None
    try:
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            rc = gate_mod.main(args)
    except KeyboardInterrupt:
        sys.stdout.write(buf.getvalue())
        raise
    except Exception as e:                                   # noqa: BLE001 - reported, not swallowed
        expect(False, "tax_gate.main raised %s: %s" % (type(e).__name__, e))
    text = buf.getvalue()
    sys.stdout.write(text)
    return rc, text


def last_line(text):
    lines = text.strip().splitlines()
    return lines[-1] if lines else ""


def gate_args(repo, wd, *args):
    return ["--repo", repo, "--ledger", os.path.join(wd, "ledger")] + list(args)


def raise_oserror(*_a, **_k):
    raise OSError("injected")


def fault_rmtree(gate_mod, work):
    """Scenario a (AC-002-4): rmtree fails; the gate still passes and warns once without the path."""
    wd = os.path.join(work, "a")
    repo = make_repo(wd)
    base = git(repo, "rev-parse", "HEAD")
    write(os.path.join(repo, "a.txt"), "two\n")
    sf = steps_file(wd, "steps-a.json", texts=default_texts(), probes=("validate.root",))
    orig = gate_mod.shutil.rmtree
    gate_mod.shutil.rmtree = raise_oserror
    try:
        rc, out = call_main(gate_mod, gate_args(repo, wd, "--bundle", "B0", "--base", "HEAD", "--steps-file", sf))
    finally:
        gate_mod.shutil.rmtree = orig                        # restore before any cleanup of our own
    expect(rc == 0, "AC-002-4: rmtree-fault gate exit %s != 0" % rc)
    expect("mode=gate passed=true" in last_line(out), "AC-002-4: last line lacks 'mode=gate passed=true'")
    expect(git(repo, "rev-list", "--count", "%s..HEAD" % base) == "1", "AC-002-4: not exactly one new commit")
    n = out.count("temporary CLAUDE_CONFIG_DIR not removed")
    expect(n == 1, "AC-002-4: 'temporary CLAUDE_CONFIG_DIR not removed' appears %d times, want 1" % n)
    roots = read_probe(probe_log(sf)).get("validate.root", [])
    expect(len(roots) == 1, "AC-002-4: %d validate.root probe lines != 1" % len(roots))
    for v, _, _ in roots:
        expect(v != "-", "AC-002-4: validate.root ran without CLAUDE_CONFIG_DIR")
        if v == "-":
            continue
        expect(v not in out and norm(v) not in os.path.normcase(out),
               "AC-002-4: gate output contains the leftover config dir path")
        expect(os.path.isdir(v), "AC-002-4: the config dir is gone although rmtree was failing (fault not reached)")
        force_rmtree(v)
        expect(not os.path.exists(v), "AC-002-4: driver could not remove the leftover config dir")
    calls(wd)


def fault_mkdtemp_gate(gate_mod, work):
    """Scenario b (AC-003-1): mkdtemp fails; validate records 126 per command and the gate stops."""
    wd = os.path.join(work, "b")
    repo = make_repo(wd)
    base = git(repo, "rev-parse", "HEAD")
    write(os.path.join(repo, "a.txt"), "two\n")
    sf = steps_file(wd, "steps-b.json", texts=default_texts(), probes=("validate.root", "validate.plugin", "refs"))
    orig = gate_mod.tempfile.mkdtemp
    gate_mod.tempfile.mkdtemp = raise_oserror
    try:
        rc, out = call_main(gate_mod, gate_args(repo, wd, "--bundle", "B0", "--base", "HEAD", "--steps-file", sf))
    finally:
        gate_mod.tempfile.mkdtemp = orig
    expect(rc == 1, "AC-003-1: mkdtemp-fault gate exit %s != 1" % rc)
    expect("[gate] 1 validate exit=126,126" in out, "AC-003-1: output lacks '[gate] 1 validate exit=126,126'")
    expect("[gate] 2 refs SKIPPED" in out, "AC-003-1: output lacks '[gate] 2 refs SKIPPED'")
    log = read_probe(probe_log(sf))
    nval = sum(len(v) for k, v in log.items() if k.startswith("validate"))
    expect(nval == 0, "AC-003-1: %d validate probe lines != 0" % nval)
    expect("passed=false commit=none" in last_line(out), "AC-003-1: last line lacks 'passed=false commit=none'")
    expect(not os.path.exists(os.path.join(repo, "docs", "taxonomy", "stage.json")),
           "AC-003-1: docs/taxonomy/stage.json not restored")
    expect(git(repo, "rev-parse", "HEAD") == base, "AC-003-1: a commit was made")
    calls(wd)


def fault_mkdtemp_revert(gate_mod, work):
    """Scenario c (DC-1): mkdtemp fails during --revert-check; the static loop goes on and only validate differs."""
    wd = os.path.join(work, "c")
    repo = make_repo(wd)
    gate_commit(repo, wd, "B0", "two\n")                     # subprocess gates, no patch active
    target = gate_commit(repo, wd, "B1", "three\n")
    sf = steps_file(wd, "steps-c.json", texts=default_texts(), probes=("validate.root", "refs"))
    orig = gate_mod.tempfile.mkdtemp
    gate_mod.tempfile.mkdtemp = raise_oserror
    try:
        rc, out = call_main(gate_mod, gate_args(repo, wd, "--bundle", "B1", "--revert-check", target,
                                                "--steps-file", sf))
    finally:
        gate_mod.tempfile.mkdtemp = orig
    expect(rc == 1, "DC-1: mkdtemp-fault revert-check exit %s != 1" % rc)
    expect("[gate] 1 validate exit=126,126" in out, "DC-1: output lacks '[gate] 1 validate exit=126,126'")
    expect("[gate] 2 refs exit=0" in out, "DC-1: output lacks '[gate] 2 refs exit=0' (loop stopped)")
    expect("[gate] revert validate exit [126, 126] != expected [0, 0]" in out,
           "DC-1: output lacks '[gate] revert validate exit [126, 126] != expected [0, 0]'")
    path = os.path.join(wd, "ledger", "B1.revert.json")
    if os.path.exists(path):
        rec = record(wd, "B1.revert.json")
        diffs = [d.get("step") for d in rec.get("exitDiffs", [])]
        expect(diffs == ["validate"], "DC-1: exitDiffs steps %s != ['validate']" % diffs)
        expect(rec.get("aborted") is True, "DC-1: revert not aborted")
    else:
        expect(False, "DC-1: ledger B1.revert.json missing")
    expect("mode=revert passed=false tree=equal" in last_line(out),
           "DC-1: last line lacks 'mode=revert passed=false tree=equal'")
    log = read_probe(probe_log(sf))
    expect(len(log.get("refs", [])) == 1, "DC-1: %d refs probe lines != 1" % len(log.get("refs", [])))
    nval = sum(len(v) for k, v in log.items() if k.startswith("validate"))
    expect(nval == 0, "DC-1: %d validate probe lines != 0" % nval)
    expect(git(repo, "rev-parse", "HEAD") == target, "DC-1: HEAD moved")
    expect(git(repo, "status", "--porcelain") == "", "DC-1: tree not clean after git revert --abort")
    calls(wd)


def fault_interrupt(gate_mod, work):
    """Scenario d (DC-2): KeyboardInterrupt inside validate still removes the config dir and restores the stage."""
    wd = os.path.join(work, "d")
    repo = make_repo(wd)
    base = git(repo, "rev-parse", "HEAD")
    write(os.path.join(repo, "a.txt"), "two\n")
    sf = steps_file(wd, "steps-d.json", texts=default_texts())
    made = []
    orig_mkdtemp, orig_run = gate_mod.tempfile.mkdtemp, gate_mod.run_cmd

    def rec_mkdtemp(*a, **k):
        p = orig_mkdtemp(*a, **k)
        made.append(p)
        return p

    def interrupt(*_a, **_k):
        raise KeyboardInterrupt

    gate_mod.tempfile.mkdtemp, gate_mod.run_cmd = rec_mkdtemp, interrupt
    interrupted = False
    try:
        call_main(gate_mod, gate_args(repo, wd, "--bundle", "B0", "--base", "HEAD", "--steps-file", sf))
    except KeyboardInterrupt:
        interrupted = True
    finally:
        gate_mod.tempfile.mkdtemp, gate_mod.run_cmd = orig_mkdtemp, orig_run
    expect(interrupted, "DC-2: tax_gate.main did not propagate KeyboardInterrupt")
    expect(len(made) == 1, "DC-2: %d config dirs created, want 1" % len(made))
    for p in made:
        expect(not os.path.exists(p), "DC-2: config dir left after KeyboardInterrupt")
        force_rmtree(p)
    expect(not os.path.exists(os.path.join(repo, "docs", "taxonomy", "stage.json")),
           "DC-2: docs/taxonomy/stage.json not restored")
    expect(git(repo, "rev-parse", "HEAD") == base, "DC-2: a commit was made")
    expect(not os.path.exists(os.path.join(wd, "ledger", "B0.gate.json")), "DC-2: ledger B0.gate.json written")
    calls(wd)


def mode_cfgfault(work):
    """In-process fault injection into tax_gate (scenarios a-d of the design, section 2.5 (c))."""
    sys.path.insert(0, os.path.join(REPO, "scripts"))
    import tax_gate                                          # noqa: E402 - path set just above
    user = make_sentinel(work)
    before = snapshot(user)
    old = os.environ.get("CLAUDE_CONFIG_DIR")
    os.environ["CLAUDE_CONFIG_DIR"] = user
    try:
        for scenario in (fault_rmtree, fault_mkdtemp_gate, fault_mkdtemp_revert, fault_interrupt):
            scenario(tax_gate, work)
            expect(os.environ.get("CLAUDE_CONFIG_DIR") == user,
                   "AC-004-3: os.environ CLAUDE_CONFIG_DIR changed by %s" % scenario.__name__)
    finally:
        if old is None:
            os.environ.pop("CLAUDE_CONFIG_DIR", None)
        else:
            os.environ["CLAUDE_CONFIG_DIR"] = old
    expect(snapshot(user) == before, "AC-004-1: caller config dir changed")
    force_rmtree(user)


MODES = {"order": mode_order, "fail": mode_fail, "warn14": mode_warn14, "revert": mode_revert,
         "passcount": mode_passcount, "cfgdir": mode_cfgdir, "cfgfault": mode_cfgfault}


def main(argv):
    if argv and argv[0] == "check":
        return sub_check(argv[1:])
    if argv and argv[0] == "probe":
        return sub_probe(argv[1:])
    if len(argv) != 2 or argv[0] not in MODES:
        print("usage: driver.py %s WORKDIR" % "|".join(MODES))
        return 2
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    MODES[argv[0]](os.path.abspath(argv[1]))
    if FAILS:
        return 1
    print("%s ok" % argv[0])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
