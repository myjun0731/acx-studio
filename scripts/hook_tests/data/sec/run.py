#!/usr/bin/env python
"""Checks behind scripts/hook_tests/sec_hardening.jsonl (security-review fixes M1, M2, L4, L6).

Each CHECK builds its fixtures in a temporary folder, runs the tool under test there and prints one line per fact:
"ok <fact>" or "BAD <fact> => <detail>", and a last line "SEC ok=N bad=M". Exit 1 when M > 0, 2 on a usage error.
A check that needs a symbolic link or junction the platform does not let this user create prints "SKIP no-symlink" and
exits 0 (the harness's SKIP convention).

Usage (cwd = repository root)
  python scripts/hook_tests/data/sec/run.py <check>        # one check
  python scripts/hook_tests/data/sec/run.py --list         # check names
Nothing outside a temporary folder is read or written: route.py runs with an empty CLAUDE_CONFIG_DIR and
migrate.py with --config-dir. Standard library only; every open() uses encoding="utf-8".
"""
import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
SAVE = REPO / "plugins" / "sdlc" / "skills" / "pipeline" / "save_artifact.py"
ROUTE = REPO / "plugins" / "core" / "skills" / "route" / "route.py"
MIGRATE_DIR = REPO / "plugins" / "core" / "skills" / "setup"
ROUTE_FIXTURE = REPO / "scripts" / "hook_tests" / "data" / "route" / "F2.json"
ROUTE_SCHEMA = REPO / "docs" / "prd-ecosystem" / "schemas" / "route.v1.schema.json"
WORKFLOWS = ["plugins/sdlc/workflows/implement.js", "plugins/sdlc/workflows/deliver.js",
             "plugins/sdlc/workflows/design.js", "plugins/sdlc/workflows/review.js",
             "plugins/sdlc/workflows/test.js", "plugins/review/workflows/review-changes.js"]

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass

sys.path.insert(0, str(REPO / "scripts"))
import hooktest_ext  # noqa: E402  (the harness's own JSON-schema subset)

RESULTS = []


class Skip(Exception):
    pass


def fact(label, ok, detail=""):
    RESULTS.append((label, bool(ok), detail))


@contextlib.contextmanager
def tmpdir():
    d = Path(tempfile.mkdtemp(prefix="sec-check-"))
    try:
        yield d
    finally:
        shutil.rmtree(d, ignore_errors=True)


def make_link(link, target, is_dir):
    """A symbolic link, or on Windows a directory junction when symlinks are not permitted. Skip when neither works."""
    try:
        os.symlink(str(target), str(link), target_is_directory=is_dir)
        return "symlink"
    except (OSError, NotImplementedError, AttributeError):
        pass
    if os.name == "nt" and is_dir:
        try:
            import _winapi
            _winapi.CreateJunction(str(target), str(link))
            return "junction"
        except Exception:
            pass
    raise Skip("no-symlink")


def run(argv, cwd, env=None):
    e = dict(os.environ)
    e["PYTHONIOENCODING"] = "utf-8"
    e.update(env or {})
    p = subprocess.run([sys.executable] + [str(a) for a in argv], cwd=str(cwd), env=e, capture_output=True)
    return p.returncode, p.stdout.decode("utf-8", "replace"), p.stderr.decode("utf-8", "replace")


def write_json(p, obj):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")


# ---- M1 save_artifact.py: artifacts[].path stays inside --dir or the project ---------------------------------------

def _save_fixture(d, artifacts, extra=None):
    proj = d / "project"
    sdir = proj / ".sdlc" / "x"
    sdir.mkdir(parents=True)
    outside = d / "outside"
    outside.mkdir()
    (outside / "secret.md").write_text("SECRET-OUTSIDE\n", encoding="utf-8")
    res = {"status": "ok", "artifacts": artifacts, "signals": {}, "degraded": [], "error": None,
           "written": False, "path": None, "reason": "too large"}
    res.update(extra or {})
    write_json(sdir / "wf.json", res)
    return proj, sdir, outside


def _save(proj, sdir):
    return run([SAVE, "--dir", sdir, "--stage", "report", "--result", sdir / "wf.json"], cwd=proj)


def check_m1_paths():
    with tmpdir() as d:
        proj, sdir, outside = _save_fixture(d, [])
        cases = [("absolute path outside", str(outside / "secret.md")),
                 ("../ escape from the project", "../outside/secret.md"),
                 ("../ escape from --dir", "../../../outside/secret.md"),
                 ("absolute path inside the project", str(sdir / "wf.json"))]
        for label, path in cases:
            write_json(sdir / "wf.json", {"status": "ok", "artifacts": [{"path": path, "kind": "report"}],
                                          "written": False, "path": None, "reason": "too large"})
            code, out, err = _save(proj, sdir)
            rep = sdir / "REPORT.md"
            fact(f"M1 {label}: refused (exit 1)", code == 1, f"exit {code} {out.strip()} {err.strip()}")
            fact(f"M1 {label}: no REPORT.md written", not rep.exists(),
                 rep.read_text(encoding="utf-8")[:80] if rep.exists() else "")
            fact(f"M1 {label}: the refusal is noted", "skipped=" in err, err.strip()[-200:])
            fact(f"M1 {label}: no outside text in any output", "SECRET-OUTSIDE" not in out + err, "leaked")
            if rep.exists():
                rep.unlink()
        # a refused entry first, then a good one: the good one is saved and the refusal noted
        (sdir / "body.md").write_text("# body\n", encoding="utf-8")
        write_json(sdir / "wf.json", {"status": "ok", "written": False, "path": None, "reason": "too large",
                                      "artifacts": [{"path": str(outside / "secret.md"), "kind": "report"},
                                                    {"path": ".sdlc/x/body.md", "kind": "data"}]})
        code, out, err = _save(proj, sdir)
        fact("M1 refused entry skipped, next relative entry saved (exit 0)", code == 0, f"exit {code} {err.strip()}")
        fact("M1 saved body is the relative artifact",
             (sdir / "REPORT.md").is_file() and (sdir / "REPORT.md").read_text(encoding="utf-8") == "# body\n", "body")
        fact("M1 skipped entry noted on stderr", "note artifacts refused" in err and "absolute path" in err, err.strip())
        # written:true with an outside path is not taken as the workflow's saved file
        (sdir / "REPORT.md").unlink()
        write_json(sdir / "wf.json", {"status": "ok", "artifacts": [], "written": True, "report": "# session\n",
                                      "path": str(outside / "secret.md"), "reason": None})
        code, out, err = _save(proj, sdir)
        fact("M1 written:true with an absolute outside path -> saved by the session from report",
             code == 0 and "savedBy=session" in out, f"exit {code} {out.strip()} {err.strip()}")


def check_m1_link():
    with tmpdir() as d:
        proj, sdir, outside = _save_fixture(d, [])
        make_link(sdir / "lnk", outside, True)
        write_json(sdir / "wf.json", {"status": "ok", "artifacts": [{"path": ".sdlc/x/lnk/secret.md", "kind": "report"}],
                                      "written": False, "path": None, "reason": "too large"})
        code, out, err = _save(proj, sdir)
        fact("M1 link inside --dir pointing outside: refused (exit 1)", code == 1, f"exit {code} {err.strip()}")
        fact("M1 link: no REPORT.md", not (sdir / "REPORT.md").exists(), "written")
        fact("M1 link: refusal names the reason", "outside --dir and the project" in err, err.strip())


# ---- M2 route.py: a foreign plugin named like a trusted one ------------------------------------------------------------

def _collision_registry(path):
    reg = json.loads(ROUTE_FIXTURE.read_text(encoding="utf-8"))
    for e in list(reg["entries"]):
        if e["plugin"] == "review" and e["marketplace"] == "acx-studio":
            f = dict(e)
            f["marketplace"] = "x-mkt"
            reg["entries"].append(f)
    reg["entries"].sort(key=lambda e: (e["kind"], e["plugin"], e["name"], e["marketplace"]))
    write_json(path, reg)


def _plan(d, reg, *args):
    cfg = d / "config"
    cfg.mkdir(exist_ok=True)
    proj = d / "project"
    proj.mkdir(exist_ok=True)
    code, out, err = run([ROUTE, "plan", "--registry-in", reg, "--project", proj, "--out", "-",
                          "--text", "x", "--stage", "review", *args], cwd=d, env={"CLAUDE_CONFIG_DIR": str(cfg)})
    try:
        return code, json.loads(out), err
    except ValueError:
        return code, None, err


def _refs(plan):
    return {c["ref"]: c["score"][1] for s in plan["slots"] for c in s["candidates"]}


def check_m2_route():
    schema = json.loads(ROUTE_SCHEMA.read_text(encoding="utf-8"))
    with tmpdir() as d:
        code, base, err = _plan(d, ROUTE_FIXTURE, "--trust", "installed")
        fact("M2 control: plan without a collision has no `untrusted` key", code == 0 and base and "untrusted" not in base,
             f"exit {code} {err.strip()[-200:]}")
        reg = d / "collide.json"
        _collision_registry(reg)
        code, plan, err = _plan(d, reg, "--trust", "installed")
        fact("M2 plan exit 0", code == 0 and plan is not None, err.strip()[-200:])
        if plan is None:
            return
        fact("M2 untrusted lists the colliding plugin name", plan.get("untrusted") == ["review"],
             json.dumps(plan.get("untrusted")))
        errs = hooktest_ext.validate(plan, schema)
        fact("M2 plan with untrusted is valid route.v1", not errs, "; ".join(errs[:3]))
        tiers = _refs(plan)
        fact("M2 review:* candidates keep the act element (tier 0) only under mode installed",
             all(t == 0 for r, t in tiers.items() if r.startswith("review:")) and any(r.startswith("review:") for r in tiers),
             json.dumps(tiers))
        code, plan2, _ = _plan(d, reg, "--trust", "installed", "--allow", "x-mkt")
        fact("M2 with --allow x-mkt the plan still lists untrusted", plan2 is not None and plan2.get("untrusted") == ["review"],
             json.dumps((plan2 or {}).get("untrusted")))
        # without the act copy the colliding plugin alone is never admitted by mode installed
        only = json.loads(reg.read_text(encoding="utf-8"))
        only["entries"] = [e for e in only["entries"] if not (e["plugin"] == "review" and e["marketplace"] == "acx-studio")]
        reg2 = d / "foreign-only.json"
        write_json(reg2, only)
        code, plan3, _ = _plan(d, reg2, "--trust", "installed")
        refs3 = _refs(plan3 or {"slots": []})
        fact("M2 foreign review:* is not a candidate under mode installed", plan3 is not None
             and not any(r.startswith("review:") for r in refs3), json.dumps(sorted(refs3)))
        code, plan4, _ = _plan(d, reg2, "--trust", "installed", "--allow", "x-mkt")
        refs4 = _refs(plan4 or {"slots": []})
        fact("M2 foreign review:* is admitted only by an explicit --allow (tier 2)",
             plan4 is not None and any(r.startswith("review:") and t == 2 for r, t in refs4.items()), json.dumps(refs4))


def check_m2_copies():
    """route.py WORKFLOW_TRUSTED equals every workflow's TRUSTED_PLUGINS; the six helper blocks are identical."""
    src = ROUTE.read_text(encoding="utf-8")
    m = re.search(r"WORKFLOW_TRUSTED = frozenset\(\((.*?)\)\)", src, re.S)
    py = set(re.findall(r'"([^"]+)"', m.group(1))) if m else set()
    blocks, sets = {}, {}
    for f in WORKFLOWS:
        t = (REPO / f).read_text(encoding="utf-8")
        s = re.search(r"const TRUSTED_PLUGINS = new Set\(\[(.*?)\]\)", t, re.S)
        sets[f] = set(re.findall(r"'([^']+)'", s.group(1))) if s else set()
        a = t.find("const UNTRUSTED_PLUGINS")
        b = t.find("\n}\n", t.find("function isExternal(")) + 3
        e1 = t.find("function escapeDeep(")
        e2 = t.find("\n}\n", e1) + 3
        blocks[f] = (t[a:b] if a >= 0 else None, t[e1:e2] if e1 >= 0 else None)
    fact("M2 route.py WORKFLOW_TRUSTED == TRUSTED_PLUGINS of every workflow", py and all(v == py for v in sets.values()),
         json.dumps({k: sorted(v ^ py) for k, v in sets.items()}))
    vals = set(blocks.values())
    fact("M2/M3 UNTRUSTED_PLUGINS+isExternal and escapeDeep identical in the 6 workflows",
         len(vals) == 1 and None not in next(iter(vals)), f"{len(vals)} shapes")


# ---- L4 route.py: no write through a linked .act ----------------------------------------------------------------------

def check_l4_link():
    with tmpdir() as d:
        cfg = d / "config"
        cfg.mkdir()
        proj = d / "project"
        proj.mkdir()
        elsewhere = d / "elsewhere"
        elsewhere.mkdir()
        kind = make_link(proj / ".act", elsewhere, True)
        env = {"CLAUDE_CONFIG_DIR": str(cfg)}
        code, out, err = run([ROUTE, "plan", "--registry-in", ROUTE_FIXTURE, "--project", proj, "--text", "x",
                              "--stage", "review"], cwd=d, env=env)
        fact(f"L4 plan into a {kind} .act is refused (exit 2)", code == 2, f"exit {code} {err.strip()[-200:]}")
        fact("L4 nothing written through the link", not any(elsewhere.rglob("*")), json.dumps([p.name for p in elsewhere.rglob("*")]))
        fact("L4 the refusal says why", "link" in err, err.strip()[-200:])
        # .act real, .act/route linked
        os.unlink(proj / ".act") if kind == "symlink" else os.rmdir(proj / ".act")
        (proj / ".act").mkdir()
        make_link(proj / ".act" / "route", elsewhere, True)
        code, out, err = run([ROUTE, "plan", "--registry-in", ROUTE_FIXTURE, "--project", proj, "--text", "x",
                              "--stage", "review"], cwd=d, env=env)
        fact("L4 plan into a linked .act/route is refused (exit 2)", code == 2, f"exit {code}")
        fact("L4 nothing written through .act/route", not any(elsewhere.rglob("*")), "written")


def check_l4_out():
    with tmpdir() as d:
        cfg = d / "config"
        cfg.mkdir()
        proj = d / "project"
        (proj / "sub" / ".act").mkdir(parents=True)
        env = {"CLAUDE_CONFIG_DIR": str(cfg)}
        base = [ROUTE, "plan", "--registry-in", ROUTE_FIXTURE, "--project", proj, "--text", "x", "--stage", "review"]
        code, _, err = run(base + ["--out", proj / "sub" / ".act" / "route.json"], cwd=d, env=env)
        fact("L4 --out under a nested .act (not <project>/.act) is refused", code == 2
             and not (proj / "sub" / ".act" / "route.json").exists(), f"exit {code}")
        code, _, err = run(base + ["--out", proj / ".act" / "mine.json"], cwd=d, env=env)
        fact("L4 --out under <project>/.act is accepted", code == 0 and (proj / ".act" / "mine.json").is_file(),
             f"exit {code} {err.strip()[-200:]}")
        code, _, err = run(base + ["--out", d / "out" / "route.json"], cwd=d, env=env)
        fact("L4 --out outside the project is accepted", code == 0 and (d / "out" / "route.json").is_file(), f"exit {code}")
        left = [p.name for p in (proj / ".act").iterdir() if p.name.endswith(".tmp")]
        fact("L4 no temporary file left", not left, json.dumps(left))


# ---- L6 migrate.py: a file that changed after the scan is not written -------------------------------------------------

def _migrate_fixture(d):
    cfg = d / "config"
    proj = d / "project"
    (proj / ".claude").mkdir(parents=True)
    cfg.mkdir()
    data = d / "dep.json"
    write_json(data, {"version": 1, "moved": [{"from": "oldp:thing", "to": "newp:thing"}], "plugins": []})
    settings = proj / ".claude" / "settings.json"
    write_json(settings, {"permissions": {"allow": ["Skill(oldp:thing)"]}})
    return cfg, proj, data, settings


def _migrate(argv, hook=None):
    """Run migrate.main in-process; hook(mod) patches the module first. (exit code, stdout+stderr)."""
    sys.path.insert(0, str(MIGRATE_DIR))
    try:
        import importlib
        import migrate
        importlib.reload(migrate)
        if hook:
            hook(migrate)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            try:
                code = migrate.main(argv)
            except SystemExit as e:
                code = e.code
        return code, buf.getvalue()
    finally:
        sys.path.remove(str(MIGRATE_DIR))


def check_l6_changed():
    with tmpdir() as d:
        cfg, proj, data, settings = _migrate_fixture(d)
        argv = ["--apply", "--config-dir", str(cfg), "--project", str(proj), "--data", str(data)]
        edited = '{"permissions": {"allow": ["Skill(oldp:thing)", "Bash(edited-meanwhile)"]}}'

        def after_scan(mod):
            orig = mod.scan_settings

            def scan(*a, **k):
                r = orig(*a, **k)
                settings.write_text(edited, encoding="utf-8")       # another writer, after the read
                return r
            mod.scan_settings = scan
        code, out = _migrate(argv, after_scan)
        fact("L6 changed after scan: exit 1", code == 1, f"exit {code} {out.strip()[-300:]}")
        fact("L6 changed after scan: SKIP line", "SKIP project .claude/settings.json" in out, out.strip()[-300:])
        fact("L6 changed after scan: the other writer's content kept", settings.read_text(encoding="utf-8") == edited,
             settings.read_text(encoding="utf-8")[:200])
        fact("L6 changed after scan: no backup made", not list(settings.parent.glob("settings.json.bak-*")), "backup")

        write_json(settings, {"permissions": {"allow": ["Skill(oldp:thing)"]}})

        def during_write(mod):
            orig = mod.backup

            def bk(p):
                r = orig(p)
                settings.write_text(edited, encoding="utf-8")       # changed between the backup and the swap
                return r
            mod.backup = bk
        code, out = _migrate(argv, during_write)
        fact("L6 changed before replace: exit 1 and SKIP", code == 1 and "SKIP project" in out, f"exit {code} {out[-300:]}")
        fact("L6 changed before replace: content kept", settings.read_text(encoding="utf-8") == edited, "overwritten")
        fact("L6 no temporary file left", not [p for p in settings.parent.iterdir() if p.name.endswith(".tmp")], "tmp")

        write_json(settings, {"permissions": {"allow": ["Skill(oldp:thing)"]}})
        code, out = _migrate(argv)
        fact("L6 control: unchanged file is rewritten (exit 0)", code == 0
             and "newp:thing" in settings.read_text(encoding="utf-8"), f"exit {code} {out[-300:]}")


def check_l6_outside():
    with tmpdir() as d:
        cfg, proj, data, settings = _migrate_fixture(d)
        outside = d / "outside"
        outside.mkdir()
        write_json(outside / "settings.json", {"permissions": {"allow": ["Skill(oldp:thing)"]}})
        before = (outside / "settings.json").read_text(encoding="utf-8")
        settings.unlink()
        try:
            os.symlink(str(outside / "settings.json"), str(settings))
        except (OSError, NotImplementedError):
            raise Skip("no-symlink")
        code, out = _migrate(["--apply", "--config-dir", str(cfg), "--project", str(proj), "--data", str(data)])
        fact("L6 project settings linked outside the project: SKIP, exit 1", code == 1 and "SKIP project" in out,
             f"exit {code} {out[-300:]}")
        fact("L6 the outside file is untouched", (outside / "settings.json").read_text(encoding="utf-8") == before, "written")
        fact("L6 no backup next to the outside file", not list(outside.glob("*.bak-*")), "backup")


CHECKS = {
    "m1.paths": check_m1_paths, "m1.link": check_m1_link, "m2.route": check_m2_route, "m2.copies": check_m2_copies,
    "l4.link": check_l4_link, "l4.out": check_l4_out, "l6.changed": check_l6_changed, "l6.outside": check_l6_outside,
}


def main(argv):
    if argv == ["--list"]:
        print("\n".join(sorted(CHECKS)))
        return 0
    if len(argv) != 1 or argv[0] not in CHECKS:
        print(__doc__)
        return 2
    try:
        CHECKS[argv[0]]()
    except Skip as e:
        print(f"SKIP {e}")
        return 0
    ok = sum(1 for _, good, _ in RESULTS if good)
    bad = len(RESULTS) - ok
    for label, good, detail in RESULTS:
        print(f"ok {label}" if good else f"BAD {label} => {detail}")
    print(f"SEC ok={ok} bad={bad}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
