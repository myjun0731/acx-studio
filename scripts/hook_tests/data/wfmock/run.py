#!/usr/bin/env python
"""Launcher for scripts/wfmock.cjs used by scripts/hook_tests/tax_wfmock.jsonl (cmd cases).

A case spec (cases/<name>.json) names the workflow, its args, the replies directory, the golden trace and the rename
table. This launcher turns it into a wfmock.cjs command line so the jsonl cases stay short, and reports
"SKIP node-missing" with exit 0 when node is not on PATH (AC-020-1: no node -> SKIP, not FAIL).

Usage (cwd = repository root)
  python scripts/hook_tests/data/wfmock/run.py run <case> [wfmock options...]     # run with recorded replies
  python scripts/hook_tests/data/wfmock/run.py golden <case> [--renames FILE]     # compare with golden/<case>.trace.json
  python scripts/hook_tests/data/wfmock/run.py record <case>... | --all           # (re)write goldens, source.commit = HEAD
  python scripts/hook_tests/data/wfmock/run.py probe <case> EXPR... [-- wfmock options]   # check facts of one run

golden: the rename table is the case's "renames" (docs/taxonomy/RENAMES.md); while that file does not exist the
comparison runs without renames (before the first move nothing is renamed). RENAMES.md lists all 99 planned moves
from B0 on, so only the rows whose new element is already on disk are applied (a filtered {"old": "new"} JSON in a
temporary file); a row whose element has not moved yet is still called by its old name. --renames overrides it.
record refuses to run without node (exit 2): a golden must never be silently skipped. --all records only the cases
whose golden is golden/<case>.trace.json (a variant case such as review-partial compares with another case's golden).

probe: runs the case with --calls (plus --prompts when the spec has "prompts") and evaluates each EXPR, a Python
expression over: o (wfmock output), r (o["result"]), n (o["counts"]), calls (o["calls"]), prompts(RE) (prompt text of
agent calls whose label matches RE), wfargs(RE) (args of workflow calls whose name matches RE), last_json(s) (JSON on
the last line of s), gate(res) (runguard's verdict for a workflow result: rg_signals.workflow_signals +
rg_breaker.criteria_status with unresolvedHigh required -> "met"/"unmet"/"unknown"), slot_default(SLOT)
(plugins/core/data/roster.json) and len/sum/min/max/any/all/sorted/set/list. Prints "ok EXPR" or "BAD EXPR => value"
per expression and a last line "PROBE ok=N bad=M"; exit 1 when M > 0. A spec may set "workflowFile" fixtures under
this directory (path relative to it) instead of a plugin workflow.
Exit code: wfmock.cjs's (0 ok, 1 compare differs, 2 usage, 3 workflow error); 0 for SKIP.
"""
import builtins, json, os, re, shutil, subprocess, sys, tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
RUNNER = REPO / "scripts" / "wfmock.cjs"

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass


def case_spec(name):
    p = HERE / "cases" / f"{name}.json"
    if not p.is_file():
        raise SystemExit(f"[wfmock] unknown case {name!r} (no cases/{name}.json)")
    return json.loads(p.read_text(encoding="utf-8"))


def rel(p):
    return Path(os.path.relpath(p, REPO)).as_posix()


def base_argv(node, spec):
    wf = rel(HERE / spec["workflowFile"]) if spec.get("workflowFile") else spec["workflow"]
    return [node, str(RUNNER), "--workflow", wf, "--args", json.dumps(spec.get("args"), ensure_ascii=False),
            "--replies", rel(HERE / spec["replies"])] + [x for m in spec.get("missing") or [] for x in ("--missing", m)]


KIND_PATH = {"skill": "skills/{n}/SKILL.md", "agent": "agents/{n}.md", "workflow": "workflows/{n}.js",
             "command": "commands/{n}.md"}
TICK = re.compile(r"`([a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9-]*)`")


def moved_renames(md):
    """{old: new} of the RENAMES.md rows whose new element exists under plugins/ (the moves done so far)."""
    pairs = {}
    for line in (REPO / md).read_text(encoding="utf-8").splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) < 4 or cells[1] not in KIND_PATH:
            continue
        old, new = TICK.fullmatch(cells[2]), TICK.fullmatch(cells[3])
        if not old or not new or old.group(1) == new.group(1):
            continue
        plugin, name = new.group(1).split(":", 1)
        if (REPO / "plugins" / plugin / KIND_PATH[cells[1]].format(n=name)).is_file():
            pairs[old.group(1)] = new.group(1)
    return pairs


def head_commit():
    try:
        p = subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True, text=True)
        return p.stdout.strip() if p.returncode == 0 else ""
    except OSError:
        return ""


def call(argv):
    p = subprocess.run(argv, cwd=str(REPO), capture_output=True)
    sys.stdout.write(p.stdout.decode("utf-8", "replace").replace("\r\n", "\n"))
    err = p.stderr.decode("utf-8", "replace").strip()
    if err:
        sys.stderr.write(err + "\n")
    return p.returncode


def runguard_gate(res):
    hooks = str(REPO / "plugins" / "runguard" / "hooks")
    if hooks not in sys.path:
        sys.path.insert(0, hooks)
    import rg_breaker, rg_signals
    return rg_breaker.criteria_status(rg_signals.workflow_signals(res if isinstance(res, dict) else {}), ["unresolvedHigh"])


def slot_default(slot):
    roster = json.loads((REPO / "plugins" / "core" / "data" / "roster.json").read_text(encoding="utf-8"))
    return roster["slots"][slot]["default"]


def probe(node, name, exprs, extra):
    spec = case_spec(name)
    argv = base_argv(node, spec) + ["--calls"] + (["--prompts", spec["prompts"]] if spec.get("prompts") else []) + extra
    p = subprocess.run(argv, cwd=str(REPO), capture_output=True)
    err = p.stderr.decode("utf-8", "replace").strip()
    if err:
        sys.stderr.write(err + "\n")
    try:
        o = json.loads(p.stdout.decode("utf-8"))
    except ValueError:
        print("BAD wfmock output is not JSON: " + p.stdout.decode("utf-8", "replace")[:300])
        print(f"PROBE ok=0 bad={len(exprs) or 1}")
        return 1
    if o.get("status") != "ok":
        print(f"note wfmock status={o.get('status')} error={o.get('error')}")
    plist = o.get("prompts") or []
    env = {
        "o": o, "r": o.get("result"), "n": o.get("counts") or {}, "calls": o.get("calls") or [],
        "prompts": lambda rx: [x["prompt"] for x in plist if "prompt" in x and re.search(rx, x.get("label") or "")],
        "wfargs": lambda rx: [x["args"] for x in plist if "workflow" in x and re.search(rx, x["workflow"])],
        "last_json": lambda s: json.loads(s.rstrip("\n").rsplit("\n", 1)[-1]),
        "gate": runguard_gate, "slot_default": slot_default, "re": re,
    }
    safe = {k: getattr(builtins, k) for k in ("len", "sum", "min", "max", "any", "all", "sorted", "set", "list", "dict",
                                              "str", "isinstance", "enumerate", "True", "False", "None")}
    ok = bad = 0
    for e in exprs:
        try:
            v = eval(e, {"__builtins__": safe}, env)
        except Exception as ex:  # a fact that cannot be computed is a failed fact
            v = f"{type(ex).__name__}: {ex}"
            print(f"BAD {e} => {v}")
            bad += 1
            continue
        if v is True:
            print(f"ok {e}")
            ok += 1
        else:
            print(f"BAD {e} => {json.dumps(v, ensure_ascii=False)[:300]}")
            bad += 1
    print(f"PROBE ok={ok} bad={bad}")
    return 1 if bad else 0


def main(argv):
    if len(argv) < 2 or argv[0] not in ("run", "golden", "record", "probe"):
        print(__doc__)
        return 2
    mode, rest = argv[0], argv[1:]
    node = shutil.which("node")
    if not node:
        if mode == "record":
            print("[wfmock] node not found: cannot record goldens")
            return 2
        print("SKIP node-missing")
        return 0
    if mode == "run":
        return call(base_argv(node, case_spec(rest[0])) + rest[1:])
    if mode == "probe":
        exprs, extra = (rest[1:rest.index("--")], rest[rest.index("--") + 1:]) if "--" in rest else (rest[1:], [])
        return probe(node, rest[0], exprs, extra)
    if mode == "golden":
        name, extra = rest[0], rest[1:]
        spec = case_spec(name)
        argv2 = base_argv(node, spec) + ["--compare", rel(HERE / spec["golden"])]
        if "--renames" not in extra and spec.get("renames") and (REPO / spec["renames"]).is_file():
            fd, tmp = tempfile.mkstemp(prefix="wfmock-renames-", suffix=".json")
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump(moved_renames(spec["renames"]), f, ensure_ascii=False, sort_keys=True)
                return call(argv2 + ["--renames", tmp] + extra)
            finally:
                os.unlink(tmp)
        if "--renames" not in extra and spec.get("renames"):
            extra += ["--renames", rel(HERE / "renames/studio.json")]
        return call(argv2 + extra)
    names = sorted(p.stem for p in (HERE / "cases").glob("*.json")
                   if case_spec(p.stem).get("golden") == f"golden/{p.stem}.trace.json") if rest == ["--all"] else rest
    commit = head_commit()
    worst = 0
    for name in names:
        spec = case_spec(name)
        argv2 = base_argv(node, spec) + ["--record", rel(HERE / spec["golden"])] + (["--commit", commit] if commit else [])
        worst = max(worst, call(argv2))
    return worst


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
