#!/usr/bin/env python
"""Checks behind scripts/hook_tests/tax_route.jsonl (TC-20 registry, TC-21 router fixtures, TC-22 determinism; B6c-03).

Each CHECK runs plugins/core/skills/route/route.py on the fixtures of this folder (made by make_fixtures.py with the
router's own registry generator, AC-013-1) and prints one line per fact: "ok <fact>" or "BAD <fact> => <detail>", and a
last line "ROUTE ok=N bad=M". Exit 1 when M > 0, 2 on a usage error. A check that needs a tool that is not installed
prints "SKIP <reason>" and exits 0 (node for the workflow mocks, the claude CLI for the live registry timing).

Every route.py run gets an empty CLAUDE_CONFIG_DIR (no user trust file, no user settings), no ACT_ROUTE, and a
temporary project folder, so nothing outside a temporary folder is read or written. Expected plans follow design 2.5
and 2.7 exactly; where the TC-21 table names only the agent lanes, the full degraded[] of the stage is listed here
(an advisory workflow slot whose default plugin is not installed degrades too, design 2.5 step 5).

Usage (cwd = repository root)
  python scripts/hook_tests/data/route/run.py <check>        # one check
  python scripts/hook_tests/data/route/run.py --list         # check names
Standard library only; every open() uses encoding="utf-8".
"""
import hashlib
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
ROUTE = REPO / "plugins" / "core" / "skills" / "route" / "route.py"
ROSTER = REPO / "plugins" / "core" / "data" / "roster.json"
ROUTE_SCHEMA = REPO / "docs" / "prd-ecosystem" / "schemas" / "route.v1.schema.json"
REGISTRY_SCHEMA = REPO / "docs" / "prd-ecosystem" / "schemas" / "act-registry.v1.schema.json"
WFMOCK = REPO / "scripts" / "wfmock.cjs"
REVIEW_WF = "plugins/sdlc/workflows/review.js"
REVIEW_REPLIES = "scripts/hook_tests/data/wfmock/replies/review"
GP = "general-purpose"

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass

sys.path.insert(0, str(REPO / "scripts"))
import hooktest_ext  # noqa: E402  (schema_problems / validate: the harness's own JSON-schema subset)

# ---- helpers -------------------------------------------------------------------------------------------------------

RESULTS = []


def fact(label, ok, detail=""):
    RESULTS.append((label, bool(ok), detail))


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


ROSTER_DATA = load(ROSTER)


def roster_default(slot_id):
    """Effective default of a slot id: its own default, else its parent's (design 2.5 step 6)."""
    slots = ROSTER_DATA["slots"]
    s = slots.get(slot_id)
    if s is None:
        base, kind = slot_id.split("/", 1)
        parent = base.rsplit(".", 1)[0] + "/" + kind
        return slots[parent]["default"]
    if s.get("default") is None and "parent" in s:
        return slots[s["parent"]]["default"]
    return s.get("default")


class Sandbox:
    """Temporary config folder (empty) and project folder; removed on exit."""

    def __enter__(self):
        self.dir = Path(tempfile.mkdtemp(prefix="route-check-"))
        self.config = self.dir / "config"
        self.project = self.dir / "project"
        self.config.mkdir()
        self.project.mkdir()
        return self

    def __exit__(self, *exc):
        shutil.rmtree(self.dir, ignore_errors=True)

    def env(self, extra=None):
        env = dict(os.environ)
        env.pop("ACT_ROUTE", None)
        env["CLAUDE_CONFIG_DIR"] = str(self.config)
        env["PYTHONIOENCODING"] = "utf-8"
        for k, v in (extra or {}).items():
            if v is None:
                env.pop(k, None)
            else:
                env[k] = v
        return env

    def route(self, *args, env=None, project=None):
        argv = [sys.executable, str(ROUTE)] + [str(a) for a in args]
        if "--project" not in args:
            argv += ["--project", str(project or self.project)]
        p = subprocess.run(argv, cwd=str(self.dir), env=self.env(env), capture_output=True)
        return p.returncode, p.stdout.decode("utf-8", "replace"), p.stderr.decode("utf-8", "replace")

    def plan(self, reg, *args, env=None, project=None, out="-"):
        """(exit, stdout text, parsed object or None) of route.py plan --registry-in <fixture>."""
        extra = ["--out", out] if out is not None else []
        code, text, err = self.route("plan", "--registry-in", HERE / f"{reg}.json", *args, *extra, env=env,
                                     project=project)
        try:
            obj = json.loads(text)
        except ValueError:
            obj = None
        if code not in (0, 3) and err.strip():
            fact(f"route.py plan {reg} stderr empty", False, err.strip()[-300:])
        return code, text, obj


def slot(obj, sid):
    for s in (obj or {}).get("slots") or []:
        if s.get("id") == sid:
            return s
    return None


def refs(s):
    return [c.get("ref") for c in (s or {}).get("candidates") or []]


_SCHEMA_CACHE = {}


def schema_errors(inst, path):
    if path not in _SCHEMA_CACHE:
        sch = load(path)
        problems = hooktest_ext.schema_problems(sch)
        if problems:
            raise SystemExit(f"[route-check] schema {path.name} unsupported: {problems[:3]}")
        _SCHEMA_CACHE[path] = sch
    return hooktest_ext.validate(inst, _SCHEMA_CACHE[path])


# ---- TC-21 fixture table (design 7.x TC-21, expected plans recomputed from design 2.5 / 2.7) ------------------------

JAVA = ["--text", "Java 변경 리뷰", "--stack", "java"]
LJ = "review.lang.java/agent"
SEC = "review.security/agent"
CHG = "review.changes/workflow"
PRE = "review.premerge/workflow"
DB = "review.db/workflow"
MIG = "review.migration/workflow"
BFJ = "implement.build-fix.java/agent"

FCASES = {
    "F1": {"reg": "F1", "argv": JAVA, "stage": "review", "chosen": {LJ: None, SEC: None, CHG: "review:review-changes"},
           "degraded": [DB, LJ, MIG, SEC], "gap": [SEC]},
    "F2": {"reg": "F2", "argv": JAVA, "stage": "review",
           "chosen": {LJ: "lang-toolkit:java-reviewer", SEC: "security:security-reviewer"},
           "cand": {LJ: ["lang-toolkit:java-reviewer"]}, "degraded": [], "gap": []},
    "F3": {"reg": "F3", "argv": JAVA, "stage": "review",
           "chosen": {LJ: "lang-toolkit:java-reviewer", SEC: "security:security-reviewer"},
           "cand": {LJ: ["lang-toolkit:java-reviewer"]}, "degraded": [], "gap": [], "absent": ["x-review"],
           "fields": {"trust": "allowlist", "trustSource": "default", "trustWarnings": []}},
    "F4": {"reg": "F3", "argv": JAVA + ["--allow", "x-review"], "stage": "review",
           "chosen": {LJ: "lang-toolkit:java-reviewer", SEC: "security:security-reviewer"},
           "cand": {LJ: ["lang-toolkit:java-reviewer", "x-review:java-auditor"]}, "degraded": [], "gap": [],
           "fields": {"trustSource": "flag"}},
    "F5": {"reg": "F5", "argv": JAVA + ["--allow", "x-review", "--allow", "y-review"], "stage": "review",
           "chosen": {LJ: "x-review:java-auditor", SEC: None},
           "cand": {LJ: ["x-review:java-auditor", "y-review:java-auditor"]}, "binding": {LJ: 1},
           "degraded": [DB, MIG, SEC], "gap": [SEC]},
    "F6": {"reg": "F6", "argv": ["--text", "영향 분석"], "stage": "analyze", "classifiedBy": "keyword",
           "chosen": {"analyze.impact/workflow": "research:impact-analysis",
                      "analyze.codemap/workflow": "research:codebase-map", "analyze.explore/agent": GP},
           "degraded": [], "gap": []},
    "F7": {"reg": "F7", "argv": ["--text", "설계"], "stage": "design", "chosen": {"design.approaches/agent": None},
           "degraded": ["design.approaches/agent", "design.compare/workflow"], "gap": []},
    "F8": {"reg": "F8", "argv": ["--text", "빌드 실패", "--stack", "java"], "stage": "implement",
           "chosen": {BFJ: "lang-toolkit:java-build-resolver"}, "binding": {BFJ: 0},
           "cand": {BFJ: ["lang-toolkit:java-build-resolver", "build:build-error-resolver"]},
           "degraded": [], "gap": []},
    "F9": {"reg": "F9", "argv": ["--text", "빌드 실패", "--stack", "java"], "stage": "implement",
           "chosen": {BFJ: "build:build-error-resolver"}, "binding": {BFJ: 1},
           "cand": {BFJ: ["build:build-error-resolver"]}, "degraded": [], "gap": []},
    "F10": {"reg": "F10", "argv": ["--text", "테스트 작성"], "stage": "test",
            "chosen": {"test.writer/agent": "qa:test-automator", "test.coverage/workflow": "qa:test-coverage-boost"},
            "degraded": [], "gap": []},
    "F11": {"reg": "F2", "argv": JAVA + ["--role", "review"], "stage": "review",
            "chosen": {LJ: "lang-toolkit:java-reviewer", SEC: "security:security-reviewer",
                       CHG: "review:review-changes", PRE: "review:pre-merge-gate"},
            "degraded": [DB, MIG], "gap": [], "fields": {"role": "review"}},
    "F12": {"reg": "F2", "argv": JAVA + ["--role", "build"], "stage": "review",
            "chosen": {LJ: None, SEC: None}, "degraded": [CHG, DB, LJ, MIG, PRE, SEC], "gap": [SEC],
            "fields": {"role": "build"}},
    "F13": {"reg": "F13", "argv": JAVA + ["--trust", "installed"], "stage": "review",
            "chosen": {CHG: "review:review-changes", LJ: "lang-toolkit:java-reviewer"},
            "cand": {CHG: ["review:review-changes", "x-review:review-changes-digest"],
                     LJ: ["lang-toolkit:java-reviewer"]},
            "degraded": [], "gap": [], "fields": {"trust": "installed", "trustSource": "flag"}},
    "F14a": {"reg": "F14", "argv": JAVA + ["--trust", "installed"], "stage": "review",
             "chosen": {LJ: None, SEC: None}, "cand": {LJ: []}, "degraded": [DB, LJ, MIG, SEC], "gap": [SEC],
             "fields": {"trust": "installed"}},
    "F14b": {"reg": "F14", "argv": JAVA + ["--trust", "installed", "--allow", "x-review"], "stage": "review",
             "chosen": {LJ: "x-review:java-auditor", SEC: None}, "degraded": [DB, MIG, SEC], "gap": [SEC],
             "fields": {"trust": "installed"}},
    "F16": {"reg": "F16", "argv": ["--text", "테스트 작성", "--trust", "installed", "--allow", "x-qa"], "stage": "test",
            "chosen": {"test.writer/agent": None}, "cand": {"test.writer/agent": []},
            "degraded": ["test.coverage/workflow", "test.writer/agent"], "gap": []},
}


def judge_plan(name, spec, code, text, obj):
    """Facts of one plan against its FCASES spec."""
    fact(f"{name} exit 0", code == 0, f"exit {code}")
    if obj is None:
        fact(f"{name} output is JSON", False, text[:300])
        return
    errs = schema_errors(obj, ROUTE_SCHEMA)
    fact(f"{name} route.v1 schema", not errs, "; ".join(errs[:3]))
    fact(f"{name} stage {spec['stage']}", obj.get("stage") == spec["stage"], obj.get("stage"))
    if "classifiedBy" in spec:
        fact(f"{name} classifiedBy {spec['classifiedBy']}", obj.get("classifiedBy") == spec["classifiedBy"],
             obj.get("classifiedBy"))
    for sid, want in spec.get("chosen", {}).items():
        s = slot(obj, sid)
        fact(f"{name} {sid} chosen {want}", s is not None and s.get("chosen") == want,
             "no slot" if s is None else s.get("chosen"))
    for sid, want in spec.get("binding", {}).items():
        s = slot(obj, sid)
        fact(f"{name} {sid} binding {want}", s is not None and s.get("binding") == want,
             "no slot" if s is None else s.get("binding"))
    for sid, want in spec.get("cand", {}).items():
        got = refs(slot(obj, sid))
        fact(f"{name} {sid} candidates {want}", got == want, json.dumps(got))
    got_deg = [d.get("slot") for d in obj.get("degraded") or []]
    fact(f"{name} degraded slots {spec['degraded']}", got_deg == spec["degraded"], json.dumps(got_deg))
    for d in obj.get("degraded") or []:
        want = {"slot": d.get("slot"), "wanted": roster_default(d.get("slot")), "used": GP, "via": "registry"}
        fact(f"{name} degraded entry {d.get('slot')} = {{slot, wanted default, used {GP}, via registry}}",
             d == want, json.dumps(d, ensure_ascii=False))
        s = slot(obj, d.get("slot"))
        fact(f"{name} {d.get('slot')} slot row degraded and chosen null",
             s is not None and s.get("chosen") is None and isinstance(s.get("degraded"), dict), json.dumps(s)[:200])
    gaps = sorted(s["id"] for s in obj.get("slots") or [] if s.get("coverageGap") is True)
    fact(f"{name} coverageGap slots {spec['gap']}", gaps == sorted(spec["gap"]), json.dumps(gaps))
    for k, v in spec.get("fields", {}).items():
        fact(f"{name} {k} = {json.dumps(v)}", obj.get(k) == v, json.dumps(obj.get(k)))
    for s in spec.get("absent", []):
        fact(f"{name} output has no {s!r} (AC-025-3)", s not in text, f"{text.count(s)} hits")
    want_roster = {s["id"]: s["chosen"] for s in obj.get("slots") or [] if s.get("chosen") != GP}
    fact(f"{name} roster = chosen per non-generic slot", obj.get("roster") == want_roster,
         json.dumps(obj.get("roster"))[:200])


def check_fixture(name):
    spec = FCASES[name]
    with Sandbox() as sb:
        code, text, obj = sb.plan(spec["reg"], *spec["argv"])
        judge_plan(name, spec, code, text, obj)


def check_F15():
    """AC-104-3: trust keys in the project's .act/route.json and .claude/settings.json are never read."""
    keys = {"trust": "installed", "allow": ["x-review"], "mode": "installed", "allowWrite": ["x-review"]}
    with Sandbox() as sb:
        _, base, _ = sb.plan("F3", *JAVA)
        proj = sb.dir / "trusting-project"
        (proj / ".act").mkdir(parents=True)
        (proj / ".claude").mkdir()
        (proj / ".act" / "route.json").write_text(json.dumps(keys), encoding="utf-8")
        (proj / ".act" / "route-trust.json").write_text(json.dumps(keys), encoding="utf-8")
        (proj / ".claude" / "settings.json").write_text(json.dumps(keys), encoding="utf-8")
        (proj / ".claude" / "route-trust.json").write_text(json.dumps(keys), encoding="utf-8")
        code, text, obj = sb.plan("F3", *JAVA, project=proj, out=None)
        fact("F15 exit 0", code == 0, f"exit {code}")
        fact("F15 stdout byte-identical to F3", text.encode("utf-8") == base.encode("utf-8"),
             f"{len(text)} vs {len(base)} chars")
        written = proj / ".act" / "route" / "route.json"
        fact("F15 .act/route/route.json = stdout", written.is_file() and written.read_bytes() == text.encode("utf-8"),
             "missing" if not written.is_file() else "differs")
        fact("F15 output has no 'x-review'", "x-review" not in text, f"{text.count('x-review')} hits")


BAD_TRUST = {"mode-everything": '{"mode": "everything"}', "not-json": "{mode: installed",
             "unknown-key": '{"mode": "installed", "trust": "installed"}', "allow-string": '{"allow": "x-review"}',
             "array": '["x-review"]'}


def check_F17():
    """AC-104-5: an invalid user trust file is ignored as a whole (defaults apply, warning on stderr and in trustWarnings); only trustWarnings differs from F3."""
    with Sandbox() as sb:
        _, base_text, base = sb.plan("F3", *JAVA)
        for label, body in sorted(BAD_TRUST.items()):
            tf = sb.dir / f"trust-{label}.json"
            tf.write_text(body, encoding="utf-8")
            code, text, obj = sb.plan("F3", *JAVA, "--trust-file", tf)
            fact(f"F17[{label}] exit 0", code == 0, f"exit {code}")
            if obj is None or base is None:
                fact(f"F17[{label}] JSON output", False, text[:200])
                continue
            fact(f"F17[{label}] trustWarnings [trust-file-invalid]", obj.get("trustWarnings") == ["trust-file-invalid"],
                 json.dumps(obj.get("trustWarnings")))
            fact(f"F17[{label}] trustSource default", obj.get("trustSource") == "default", obj.get("trustSource"))
            a = dict(obj)
            b = dict(base)
            a.pop("trustWarnings")
            b.pop("trustWarnings")
            fact(f"F17[{label}] everything else equals F3", a == b, "differs")
            fact(f"F17[{label}] no 'x-review' in output", "x-review" not in text, f"{text.count('x-review')} hits")
        # control: a valid user file is read (so the cases above prove the defaults apply, not an unread file)
        tf = sb.dir / "trust-valid.json"
        tf.write_text('{"mode": "allowlist", "allow": ["x-review"]}', encoding="utf-8")
        code, text, obj = sb.plan("F3", *JAVA, "--trust-file", tf)
        fact("F17[control] valid file -> trustSource user-file", (obj or {}).get("trustSource") == "user-file",
             (obj or {}).get("trustSource"))
        fact("F17[control] valid file admits x-review in the java lane",
             "x-review:java-auditor" in refs(slot(obj, LJ)), json.dumps(refs(slot(obj, LJ))))
        # the default location <CLAUDE_CONFIG_DIR>/act/route-trust.json is the user file
        (sb.config / "act").mkdir()
        (sb.config / "act" / "route-trust.json").write_text('{"mode": "everything"}', encoding="utf-8")
        code, text, obj = sb.plan("F3", *JAVA)
        fact("F17[config-dir] broken default-location file -> trust-file-invalid",
             (obj or {}).get("trustWarnings") == ["trust-file-invalid"], json.dumps((obj or {}).get("trustWarnings")))


def check_F16_control():
    """AC-104-4 control: the same x-qa writer is admitted once its marketplace is in allowWrite."""
    with Sandbox() as sb:
        tf = sb.dir / "trust.json"
        tf.write_text('{"mode": "installed", "allow": [], "allowWrite": ["x-qa"]}', encoding="utf-8")
        code, text, obj = sb.plan("F16", "--text", "테스트 작성", "--trust-file", tf)
        s = slot(obj, "test.writer/agent")
        fact("F16c exit 0", code == 0, f"exit {code}")
        fact("F16c allowWrite x-qa -> test.writer chosen x-qa:test-writer",
             s is not None and s.get("chosen") == "x-qa:test-writer", json.dumps(s)[:200])
        fact("F16c trustSource user-file", (obj or {}).get("trustSource") == "user-file", (obj or {}).get("trustSource"))


# ---- keywords (AC-013-4) -------------------------------------------------------------------------------------------

KCASES = {"K1": ("리뷰", "review"), "K2": ("영향", "analyze"), "K3": ("설계", "design"), "K4": ("테스트", "test"),
          "K5": ("빌드 실패", "implement")}


def check_K0():
    with Sandbox() as sb:
        code, text, obj = sb.plan("F2", "--text", "정리 좀 해줘", out=None)
        fact("K0 exit 3", code == 3, f"exit {code}")
        fact("K0 stdout is exactly {needsSessionClassification: true}",
             text == json.dumps({"needsSessionClassification": True}, indent=2) + "\n", text[:200])
        fact("K0 writes no route.json", not (sb.project / ".act" / "route" / "route.json").exists(), "written")
        code, text, obj = sb.plan("F2", "--text", "정리 좀 해줘", "--stage", "implement", "--classified-by", "session")
        fact("K0' exit 0", code == 0, f"exit {code}")
        fact("K0' classifiedBy session", (obj or {}).get("classifiedBy") == "session", (obj or {}).get("classifiedBy"))
        fact("K0' stage implement", (obj or {}).get("stage") == "implement", (obj or {}).get("stage"))
        code, text, obj = sb.plan("F2", "--text", "정리 좀 해줘", "--stage", "implement")
        fact("K0'' --stage alone -> classifiedBy session", (obj or {}).get("classifiedBy") == "session",
             (obj or {}).get("classifiedBy"))
        fact("K0' request text not echoed", "정리" not in text, "echoed")


def check_K(name):
    word, stage = KCASES[name]
    with Sandbox() as sb:
        code, text, obj = sb.plan("F2", "--text", word)
        fact(f"{name} {word!r} exit 0", code == 0, f"exit {code}")
        fact(f"{name} {word!r} -> stage {stage}", (obj or {}).get("stage") == stage, (obj or {}).get("stage"))
        fact(f"{name} classifiedBy keyword", (obj or {}).get("classifiedBy") == "keyword",
             (obj or {}).get("classifiedBy"))


def check_K_items():
    """Every roster keyword item has a K case, and every match word of every item routes to that item's stage."""
    stages_with_case = {st for _, st in KCASES.values()}
    with Sandbox() as sb:
        for i, item in enumerate(ROSTER_DATA.get("keywords") or []):
            fact(f"keyword item {i} ({item['stage']}) has a K fixture", item["stage"] in stages_with_case, "no K case")
            for word in item.get("match") or []:
                code, text, obj = sb.plan("F2", "--text", f"please {word} now")
                fact(f"keyword {word!r} -> {item['stage']} (keyword)",
                     code == 0 and (obj or {}).get("stage") == item["stage"]
                     and (obj or {}).get("classifiedBy") == "keyword", f"exit {code} stage {(obj or {}).get('stage')}")
                if item.get("slots"):
                    ids = {s["id"].split("/")[0] for s in (obj or {}).get("slots") or []}
                    for extra in item["slots"]:
                        fact(f"keyword {word!r} adds slot {extra}", extra.split("/")[0] in ids
                             or any(i2.startswith(extra.split("/")[0] + ".") for i2 in ids), json.dumps(sorted(ids)))


# ---- schema, max8, list --------------------------------------------------------------------------------------------

def check_schema():
    with Sandbox() as sb:
        code, text, obj = sb.plan("F2", *JAVA)
        errs = schema_errors(obj, ROUTE_SCHEMA) if obj is not None else ["not JSON"]
        fact("F2 plan is valid route.v1", not errs, "; ".join(errs[:3]))
        fact("F2 plan text = json.dumps(sort_keys, indent=2, ensure_ascii=False) + LF",
             obj is not None and text == json.dumps(obj, sort_keys=True, ensure_ascii=False, indent=2) + "\n", "form")
    bad = dict(obj or {})
    bad["schema"] = "route.v0"
    fact("sentinel: a wrong schema const is invalid", bool(schema_errors(bad, ROUTE_SCHEMA)), "accepted")


def check_max8():
    with Sandbox() as sb:
        code, text, obj = sb.plan("max12", "--text", "x", "--stage", "analyze")
        s = slot(obj, "analyze.impact/workflow")
        reg = load(HERE / "max12.json")
        n = sum(1 for e in reg["entries"] if e["kind"] == "workflow" and "impact" in e["name"])
        fact("max12 fixture has 12 matching workflows", n == 12, str(n))
        fact("analyze.impact/workflow candidates = 8 (AC-013-5)", len(refs(s)) == 8, str(len(refs(s))))
        fact("first candidate is the default", refs(s)[:1] == ["research:impact-analysis"], json.dumps(refs(s)[:1]))
        fact("candidates in score order", [c["score"] for c in s["candidates"]] == sorted(c["score"] for c in s["candidates"]),
             "unsorted")


def check_list(name):
    with Sandbox() as sb:
        code, text, err = sb.route("list", "--registry-in", HERE / f"{name}.json")
        fact(f"list {name} exit 0", code == 0, f"exit {code} {err.strip()[-200:]}")
        lines = text.splitlines()
        if name == "F1":
            for r in ("research", "arch", "build", "qa"):
                fact(f"list F1 role {r} missing with install command",
                     f"role {r} missing  claude plugin install {r}@acx-studio" in lines, text)
            # docs: sdlc:retro carries the docs tag (mapping.json), so F1 has one docs-tagged element -> partial
            fact("list F1 role docs partial (sdlc:retro tagged docs) with install command",
                 any(ln.startswith("role docs partial (1 elements tagged docs") and
                     ln.endswith("claude plugin install docs@acx-studio") for ln in lines), text)
            fact("list F1 role review installed", "role review installed" in lines, text)
        else:
            for r in ("research", "arch", "build", "qa", "review", "docs"):
                fact(f"list F2 role {r} installed", f"role {r} installed" in lines, text)
        fact(f"list {name} runguard missing with install command",
             any(ln.startswith("foundation runguard missing  claude plugin install runguard@acx-studio") for ln in lines), text)
        fact(f"list {name} order research, arch, build, qa, review, docs, runguard",
             [ln.split()[1] for ln in lines[:7]] == ["research", "arch", "build", "qa", "review", "docs", "runguard"],
             json.dumps([ln.split()[1] for ln in lines[:7]]))


def check_list_external():
    with Sandbox() as sb:
        code, text, _ = sb.route("list", "--registry-in", HERE / "F3.json", "--show-external")
        fact("list --show-external default trust admits nothing external", "external " not in text, text)
        code, text, _ = sb.route("list", "--registry-in", HERE / "F3.json", "--show-external", "--allow", "x-review")
        fact("list --show-external --allow x-review -> read-advisory, read-blocks",
             "external agent x-review:java-auditor admitted: read-advisory, read-blocks" in text.splitlines(), text)


# ---- determinism (TC-22, AC-013-3) ---------------------------------------------------------------------------------

def check_det_twice():
    with Sandbox() as sb:
        _, a, _ = sb.plan("F2", *JAVA)
        _, b, _ = sb.plan("F2", *JAVA)
        fact("F2 plan twice: same bytes", a.encode("utf-8") == b.encode("utf-8") and a, "differs")
        _, a, _ = sb.route("list", "--registry-in", HERE / "F2.json")
        _, b, _ = sb.route("list", "--registry-in", HERE / "F2.json")
        fact("F2 list twice: same bytes", a == b and a, "differs")


def check_det_shuffle():
    with Sandbox() as sb:
        _, base, _ = sb.plan("F2", *JAVA, env={"PYTHONHASHSEED": "0"})
        for seed, hs in ((1, "0"), (2, "12345"), (3, "random")):
            reg = load(HERE / f"shuffle-{seed}.json")
            f2 = load(HERE / "F2.json")
            fact(f"shuffle-{seed} holds F2's entries in another order",
                 reg["entries"] != f2["entries"] and sorted(map(json.dumps, reg["entries"])) == sorted(
                     map(json.dumps, f2["entries"])), "same order or other entries")
            for args in (JAVA, ["--text", "빌드 실패", "--stack", "java"], ["--text", "x", "--stage", "analyze"]):
                _, ref_text, _ = sb.plan("F2", *args, env={"PYTHONHASHSEED": "0"})
                _, text, _ = sb.plan(f"shuffle-{seed}", *args, env={"PYTHONHASHSEED": hs})
                fact(f"shuffle-{seed} PYTHONHASHSEED={hs} {args[1]!r}: bytes equal F2",
                     text.encode("utf-8") == ref_text.encode("utf-8") and text, "differs")
        _, again, _ = sb.plan("F2", *JAVA, env={"PYTHONHASHSEED": "random"})
        fact("F2 with PYTHONHASHSEED=random equals PYTHONHASHSEED=0", again == base, "differs")


NOPATH = [r"\d{4}-\d{2}-\d{2}T", r"[A-Za-z]:\\", "/" + "home/", "/" + "Users/"]   # split: no home root literal


def check_det_nopath():
    with Sandbox() as sb:
        outs = []
        for name, spec in sorted(FCASES.items()):
            outs.append((name, sb.plan(spec["reg"], *spec["argv"])[1]))
        reg_texts = [(p.name, p.read_text(encoding="utf-8")) for p in sorted(HERE.glob("*.json"))]
        for rx in NOPATH:
            hits = [n for n, t in outs + reg_texts if re.search(rx, t)]
            fact(f"plans and registries have no {rx!r}", not hits, " ".join(hits))
        proj_name = sb.project.name
        hits = [n for n, t in outs if proj_name in t or str(sb.dir) in t]
        fact("plans carry no sandbox path", not hits, " ".join(hits))


# ---- AC-014-1 / AC-014-2: route plan -> args.roster -> review.js mock ----------------------------------------------

def _wfmock(node, roster):
    args = {"dir": ".sdlc/mock", "baseRef": "HEAD~1", "fix": True, "testCmd": "make test", "roster": roster}
    p = subprocess.run([node, str(WFMOCK), "--workflow", REVIEW_WF, "--args", json.dumps(args, ensure_ascii=False),
                        "--replies", REVIEW_REPLIES, "--calls"], cwd=str(REPO), capture_output=True)
    try:
        return json.loads(p.stdout.decode("utf-8"))
    except ValueError:
        return {"status": "runner-error", "error": p.stderr.decode("utf-8", "replace")[-300:]}


def _gate(res):
    hooks = str(REPO / "plugins" / "runguard" / "hooks")
    if hooks not in sys.path:
        sys.path.insert(0, hooks)
    import rg_breaker
    import rg_signals
    return rg_breaker.criteria_status(rg_signals.workflow_signals(res if isinstance(res, dict) else {}),
                                      ["unresolvedHigh"])


def check_degrade(which):
    node = shutil.which("node")
    reg = {"review": "F2-noreview", "security": "F2-nosec"}[which]
    with Sandbox() as sb:
        code, text, plan = sb.plan(reg, *JAVA)
    fact(f"{reg} plan exit 0", code == 0, f"exit {code}")
    plan = plan or {}
    if which == "review":
        missing = sorted(s["id"] for s in plan.get("slots") or [] if roster_default(s["id"]) and
                         str(roster_default(s["id"])).startswith("review:"))
        fact("F2-noreview: the review plugin's slots exist in the stage", missing == [CHG, PRE], json.dumps(missing))
        got = {d["slot"]: d for d in plan.get("degraded") or []}
        for sid in missing:
            fact(f"F2-noreview plan degraded has {{slot, wanted, used, via}} for {sid}",
                 got.get(sid) == {"slot": sid, "wanted": roster_default(sid), "used": GP, "via": "registry"},
                 json.dumps(got.get(sid)))
        fact("F2-noreview: no other slot degraded", sorted(got) == missing, json.dumps(sorted(got)))
    else:
        s = slot(plan, SEC)
        fact("F2-nosec plan: security slot coverageGap true", s is not None and s.get("coverageGap") is True,
             json.dumps(s)[:200])
        fact("F2-nosec plan: roster binds review.security/agent to null", (plan.get("roster") or {}).get(SEC, 1) is None,
             json.dumps(plan.get("roster")))
    if not node:
        print("SKIP node-missing")
        return
    o = _wfmock(node, plan.get("roster"))
    r = o.get("result") if isinstance(o.get("result"), dict) else {}
    fact(f"review.js mock with the {reg} roster ran (wfmock status ok)", o.get("status") == "ok",
         f"{o.get('status')} {o.get('error')}")
    fact(f"review.js result status != error", r.get("status") in ("ok", "degraded"), json.dumps(r.get("status")))
    fact(f"review.js took the plan's roster (rosterSource args)", r.get("rosterSource") == "args",
         json.dumps(r.get("rosterSource")))
    for d in r.get("degraded") or []:
        fact(f"review.js degraded entry {d.get('slot')} has slot, wanted, used, via",
             set(d) == {"slot", "wanted", "used", "via"}, json.dumps(d))
    if which == "security":
        fact("review.js coverageGap true (AC-014-2)", r.get("coverageGap") is True, json.dumps(r.get("coverageGap")))
        fact("review.js degraded has review.security/agent via registry",
             {"slot": SEC, "wanted": roster_default(SEC), "used": GP, "via": "registry"} in (r.get("degraded") or []),
             json.dumps(r.get("degraded")))
        fact("runguard gate verdict is not a pass (unmet)", _gate(r) == "unmet", _gate(r))


# ---- registry (TC-20) ----------------------------------------------------------------------------------------------

def _plugin_tree(root, name, version="1.0.0", workflow=True):
    d = root / name
    (d / "skills" / "s1").mkdir(parents=True)
    (d / "skills" / "s1" / "SKILL.md").write_text("---\nname: s1\ndescription: x\ntags: [docs]\n---\n",
                                                   encoding="utf-8")
    (d / "agents").mkdir()
    (d / "agents" / "a1.md").write_text("---\nname: a1\ndescription: x\ntools: Read, Grep\n---\n", encoding="utf-8")
    if workflow:
        (d / "workflows").mkdir()
        (d / "workflows" / "w.js").write_text("export const meta = {\n  name: 'w',\n  description: 'x',\n"
                                              "  tags: ['review', 'qa'],\n}\nreturn 1\n", encoding="utf-8")
        (d / "workflows" / "README.md").write_text("# not a workflow\n", encoding="utf-8")
    return d


def _listing(sb, versions=None, disabled=("delta",)):
    src = sb.dir / "plugins"
    if not src.exists():
        for n in ("alpha", "beta", "gamma", "delta"):
            _plugin_tree(src, n, workflow=(n == "gamma"))
    versions = versions or {}
    items = [{"id": f"{n}@acx-studio", "version": versions.get(n, "1.0.0"), "enabled": n not in disabled, "scope": "user",
              "installPath": str(src / n)} for n in ("alpha", "beta", "gamma", "delta")]
    path = sb.dir / "list.json"
    path.write_text(json.dumps(items), encoding="utf-8")
    return path


def _registry_file(sb):
    return sb.project / ".act" / "route" / "registry.json"


def check_reg_enabled():
    with Sandbox() as sb:
        code, text, err = sb.route("registry", "--from-list", _listing(sb))
        fact("registry --from-list exit 0", code == 0, err.strip()[-200:])
        reg = load(_registry_file(sb))
        plugins = sorted(e["name"] for e in reg["entries"] if e["kind"] == "plugin")
        fact("plugin set = the enabled plugins of the list (3 of 4, AC-012-1)", plugins == ["alpha", "beta", "gamma"],
             json.dumps(plugins))
        fact("no element of the disabled plugin", not any(e["plugin"] == "delta" for e in reg["entries"]), "delta")
        errs = schema_errors(reg, REGISTRY_SCHEMA)
        fact("registry is valid act-registry.v1", not errs, "; ".join(errs[:3]))
        keys = [(e["kind"], e["plugin"], e["name"]) for e in reg["entries"]]
        fact("entries sorted by (kind, plugin, name)", keys == sorted(keys), "unsorted")
        a1 = [e for e in reg["entries"] if e["kind"] == "agent" and e["plugin"] == "alpha"]
        fact("agent tools from frontmatter", a1 and a1[0]["tools"] == ["Grep", "Read"] and a1[0]["toolsOmitted"] is False,
             json.dumps(a1))
        fact("summary line printed", text.startswith("[core:route] registry built: plugins 3"), text.strip())


def check_reg_workflow():
    with Sandbox() as sb:
        sb.route("registry", "--from-list", _listing(sb))
        reg = load(_registry_file(sb))
        wf = [e for e in reg["entries"] if e["kind"] == "workflow"]
        fact("workflows/w.js -> one kind=workflow entry (AC-012-2)",
             [(e["plugin"], e["name"]) for e in wf] == [("gamma", "w")], json.dumps(wf))
        fact("workflow tags from meta", wf and wf[0]["tags"] == ["qa", "review"], json.dumps(wf))
        fact("workflows/README.md is not a workflow", not any(e["name"] == "README" for e in wf), "README listed")


def check_reg_hash():
    with Sandbox() as sb:
        lst = _listing(sb)
        sb.route("registry", "--from-list", lst)
        a = load(_registry_file(sb))
        sb.route("registry", "--from-list", lst)
        b = load(_registry_file(sb))
        fact("same input twice -> same installSetHash (AC-012-3)", a["installSetHash"] == b["installSetHash"], "differs")
        fact("same input twice -> same registry bytes", a == b, "differs")
        want = hashlib.sha256("\n".join(sorted(f"{n}@acx-studio@1.0.0" for n in ("alpha", "beta", "gamma")))
                              .encode("utf-8")).hexdigest()
        fact("installSetHash = sha256 of sorted plugin@marketplace@version", a["installSetHash"] == want, "other hash")
        sb.route("registry", "--from-list", _listing(sb, versions={"beta": "1.0.1"}))
        c = load(_registry_file(sb))
        fact("one version changed -> another installSetHash", c["installSetHash"] != a["installSetHash"], "same")
        sb.route("registry", "--from-list", _listing(sb, versions={"delta": "9.9.9"}))
        d = load(_registry_file(sb))
        fact("a disabled plugin's version does not change the hash", d["installSetHash"] == a["installSetHash"],
             "changed")


def _snapshot(root):
    out = {}
    for p in sorted(Path(root).rglob("*")):
        rel = p.relative_to(root).as_posix()
        if rel == ".act" or rel.startswith(".act/") or not p.is_file():
            continue
        out[rel] = hashlib.sha256(p.read_bytes()).hexdigest()
    return out


def check_reg_nogit():
    with Sandbox() as sb:
        (sb.project / "src").mkdir()
        (sb.project / "src" / "App.java").write_text("class App {}\n", encoding="utf-8")
        (sb.project / ".claude").mkdir()
        (sb.project / ".claude" / "settings.json").write_text("{}\n", encoding="utf-8")
        before = _snapshot(sb.project)
        sb.route("registry", "--from-list", _listing(sb))
        sb.plan("F2", *JAVA, out=None)
        after = _snapshot(sb.project)
        fact("files outside .act/ unchanged after registry and plan (AC-012-4)", before == after,
             json.dumps(sorted(set(after) ^ set(before)) or "content changed"))
        fact("outputs under .act/route/", _registry_file(sb).is_file()
             and (sb.project / ".act" / "route" / "route.json").is_file(), "missing")
        code, _, err = sb.route("plan", "--registry-in", HERE / "F2.json", *JAVA, "--out", sb.project / "route.json")
        fact("--out inside the project but outside .act is refused (exit 2)", code == 2, f"exit {code}")
        fact("refused --out wrote nothing", not (sb.project / "route.json").exists(), "written")


FAKE_CLAUDE = r'''
import json, os, sys
d = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(d, "calls.txt"), "a", encoding="utf-8") as f:
    f.write(" ".join(sys.argv[1:]) + "\n")
with open(os.path.join(d, "listing.json"), encoding="utf-8") as f:
    sys.stdout.write(f.read())
'''


def _fake_claude(sb, listing):
    bindir = sb.dir / "bin"
    bindir.mkdir()
    (bindir / "fake_claude.py").write_text(FAKE_CLAUDE, encoding="utf-8")
    shutil.copy(listing, bindir / "listing.json")
    if os.name == "nt":
        (bindir / "claude.cmd").write_text(f'@"{sys.executable}" "%~dp0fake_claude.py" %*\r\n', encoding="utf-8")
    else:
        sh = bindir / "claude"
        sh.write_text(f'#!/bin/sh\nexec "{sys.executable}" "$(dirname "$0")/fake_claude.py" "$@"\n', encoding="utf-8")
        sh.chmod(0o755)
    return bindir


def _calls(bindir):
    p = bindir / "calls.txt"
    return p.read_text(encoding="utf-8").splitlines() if p.is_file() else []


def check_reg_cache():
    with Sandbox() as sb:
        bindir = _fake_claude(sb, _listing(sb))
        (sb.config / "plugins").mkdir()
        installed = sb.config / "plugins" / "installed_plugins.json"
        installed.write_text('{"version": 2, "plugins": {}}', encoding="utf-8")
        env = {"PATH": str(bindir) + os.pathsep + os.environ.get("PATH", "")}
        c1, t1, e1 = sb.route("registry", env=env)
        fact("first live registry run calls claude once", len(_calls(bindir)) == 1 and c1 == 0,
             f"calls {len(_calls(bindir))} exit {c1} {e1.strip()[-200:]}")
        fact("claude called as `plugin list --json`", _calls(bindir)[:1] == ["plugin list --json"],
             json.dumps(_calls(bindir)))
        c2, t2, _ = sb.route("registry", env=env)
        fact("same install stamp -> cached, no claude call (AC-013-5)", len(_calls(bindir)) == 1 and "cached" in t2,
             f"calls {len(_calls(bindir))} {t2.strip()}")
        sb.route("plan", "--text", "리뷰", "--out", "-", env=env)
        fact("plan without --registry-in reuses the cache", len(_calls(bindir)) == 1, f"calls {len(_calls(bindir))}")
        installed.write_text('{"version": 2, "plugins": {"alpha@acx-studio": []}}', encoding="utf-8")
        sb.route("registry", env=env)
        fact("install stamp changed -> claude called again", len(_calls(bindir)) == 2, f"calls {len(_calls(bindir))}")
        sb.route("registry", "--refresh", env=env)
        fact("--refresh -> claude called again", len(_calls(bindir)) == 3, f"calls {len(_calls(bindir))}")


def check_reg_single():
    hits = []
    for top in ("plugins", "scripts"):
        for p in sorted((REPO / top).rglob("*.py")):
            if "__pycache__" in p.parts:
                continue
            for ln in p.read_text(encoding="utf-8", errors="replace").splitlines():
                if re.match(r"\s*def scan_plugin_dir\b", ln):
                    hits.append(p.relative_to(REPO).as_posix())
    fact("exactly one `def scan_plugin_dir` in plugins/ and scripts/ (AC-028-2)",
         hits == ["plugins/core/scripts/act_elements.py"], json.dumps(hits))


def check_reg_fixtures():
    p = subprocess.run([sys.executable, str(HERE / "make_fixtures.py"), "--check"], cwd=str(REPO), capture_output=True)
    out = p.stdout.decode("utf-8", "replace")
    fact("fixture registries are what make_fixtures.py makes with route.py registry (AC-013-1)", p.returncode == 0,
         out.strip()[-300:] + p.stderr.decode("utf-8", "replace")[-200:])
    for f in sorted(HERE.glob("*.json")):
        reg = load(f)
        errs = schema_errors(reg, REGISTRY_SCHEMA)
        fact(f"{f.name} is valid act-registry.v1", not errs, "; ".join(errs[:3]))


def _perf_env(sb):
    """Environment for the live timing: the sandbox's empty config folder and home, no CLAUDE*/ANTHROPIC* keys."""
    home = sb.dir / "home"
    home.mkdir(exist_ok=True)
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("CLAUDE", "ANTHROPIC"))}
    env.update({"CLAUDE_CONFIG_DIR": str(sb.config), "HOME": str(home), "USERPROFILE": str(home),
                "PYTHONIOENCODING": "utf-8", "DISABLE_AUTOUPDATER": "1", "DISABLE_TELEMETRY": "1",
                "DISABLE_ERROR_REPORTING": "1", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1"})
    env.pop("ACT_ROUTE", None)
    return env


def check_reg_perf():
    """AC-026-1 (bench): live `registry --refresh` five times, median <= 3.0 s.

    The install set is built in the sandbox's own empty config folder: this repository is added as a local directory
    marketplace and every plugin of .claude-plugin/marketplace.json is installed there, so the real user config is
    never read or written. The timing covers the real `claude plugin list --json` call and the element scan."""
    exe = shutil.which("claude")
    if not exe:
        print("SKIP claude-missing")
        return
    names = [p["name"] for p in load(REPO / ".claude-plugin" / "marketplace.json")["plugins"]]
    with Sandbox() as sb:
        env = _perf_env(sb)

        def cli(*args):
            if "-p" in args or "--print" in args:
                raise RuntimeError("model calls are not allowed")
            p = subprocess.run([exe] + list(args), cwd=str(sb.dir), env=env, stdin=subprocess.DEVNULL,
                               capture_output=True, timeout=120)
            return p.returncode

        if cli("plugin", "marketplace", "add", str(REPO)) != 0:
            fact("local marketplace added to the sandbox config", False, "claude plugin marketplace add failed")
            return
        failed = [n for n in names if cli("plugin", "install", f"{n}@acx-studio") != 0]
        fact("every act plugin installs into the sandbox config", not failed, " ".join(failed))
        times, text = [], ""
        for _ in range(5):
            t0 = time.perf_counter()
            p = subprocess.run([sys.executable, str(ROUTE), "registry", "--refresh", "--project", str(sb.project)],
                               cwd=str(sb.dir), env=env, capture_output=True)
            times.append(time.perf_counter() - t0)
            text = p.stdout.decode("utf-8", "replace")
            if p.returncode != 0:
                fact("live registry --refresh exit 0", False, p.stderr.decode("utf-8", "replace").strip()[-200:])
                return
        m = re.search(r"plugins (\d+)", text)
        count = int(m.group(1)) if m else 0
        fact("live registry lists every installed act plugin", count >= len(names), f"plugins {count} < {len(names)}")
        med = statistics.median(times)
        print(f"      [perf] registry --refresh x5 median={med:.2f}s ({' '.join('%.2f' % t for t in times)}); {text.strip()}")
        fact("live registry median <= 3.0 s (AC-026-1)", med <= 3.0, f"{med:.2f}s")


# ---- stage span (plan --to) ----------------------------------------------------------------------------------------

STAGES = ROSTER_DATA["stages"]


def _without_stages(obj):
    d = dict(obj or {})
    d.pop("stages", None)
    return d


def check_span_default():
    """Without --to the plan is the single-stage plan (no `stages`); --to <entry stage> only adds stages [entry]."""
    with Sandbox() as sb:
        code, text, obj = sb.plan("F2", *JAVA)
        fact("span.default exit 0", code == 0, f"exit {code}")
        fact("span.default no --to -> no stages key", obj is not None and "stages" not in obj, json.dumps(sorted(obj or {})))
        fact("span.default no --to -> every slot of the entry stage review",
             bool(obj and obj.get("slots")) and all(r["id"].startswith("review.") for r in obj["slots"]),
             json.dumps([r["id"] for r in (obj or {}).get("slots") or []])[:300])
        code2, text2, obj2 = sb.plan("F2", *JAVA, "--to", "review")
        fact("span.default --to review exit 0", code2 == 0, f"exit {code2}")
        fact("span.default --to review -> stages [review]", (obj2 or {}).get("stages") == ["review"],
             json.dumps((obj2 or {}).get("stages")))
        fact("span.default --to review without stages = the plan without --to, byte for byte",
             obj2 is not None and json.dumps(_without_stages(obj2), sort_keys=True, ensure_ascii=False, indent=2) + "\n" == text,
             "differs")
        _, text3, _ = sb.plan("F2", *JAVA)
        fact("span.default no --to twice -> same bytes", text3 == text and text, "differs")


def check_span_all():
    """--stage analyze --to report: stages = roster stages, and every row/binding equals the per-stage plans united."""
    with Sandbox() as sb:
        code, text, obj = sb.plan("F2", *JAVA, "--stage", "analyze", "--to", "report")
        fact("span.all exit 0", code == 0, f"exit {code}")
        if obj is None:
            fact("span.all output is JSON", False, text[:300])
            return
        fact("span.all stages = roster stages in order", obj.get("stages") == STAGES, json.dumps(obj.get("stages")))
        fact("span.all stage stays the entry stage analyze", obj.get("stage") == "analyze", obj.get("stage"))
        fact("span.all classifiedBy session", obj.get("classifiedBy") == "session", obj.get("classifiedBy"))
        rows, roster, degraded = {}, {}, []
        for st in STAGES:
            c, _, one = sb.plan("F2", *JAVA, "--stage", st)
            fact(f"span.all per-stage plan {st} exit 0", c == 0, f"exit {c}")
            for r in (one or {}).get("slots") or []:
                rows[r["id"]] = r
            roster.update((one or {}).get("roster") or {})
            degraded += (one or {}).get("degraded") or []
        got_ids = [r["id"] for r in obj.get("slots") or []]
        fact("span.all slots = the six per-stage plans united, sorted by id", got_ids == sorted(rows),
             json.dumps(sorted(set(got_ids) ^ set(rows))))
        fact("span.all covers a slot of every stage", {i.split(".")[0] for i in got_ids} == set(STAGES),
             json.dumps(sorted({i.split(".")[0] for i in got_ids})))
        fact("span.all every slot row equals its per-stage row", all(rows.get(r["id"]) == r for r in obj.get("slots") or []),
             "row differs")
        fact("span.all roster = the per-stage rosters united", obj.get("roster") == roster, json.dumps(obj.get("roster"))[:300])
        fact("span.all degraded = the per-stage degraded united, sorted by slot",
             obj.get("degraded") == sorted(degraded, key=lambda x: x["slot"]), json.dumps(obj.get("degraded"))[:300])
        fact("span.all request text not echoed", "리뷰" not in text, "echoed")
        # keyword classification: '영향' -> analyze, --to report spans from the classified stage
        code, text, obj = sb.plan("F2", "--text", "영향", "--to", "report")
        fact("span.all keyword '영향' --to report exit 0", code == 0, f"exit {code}")
        fact("span.all keyword -> stage analyze, classifiedBy keyword, stages all six",
             (obj or {}).get("stage") == "analyze" and (obj or {}).get("classifiedBy") == "keyword"
             and (obj or {}).get("stages") == STAGES, json.dumps({k: (obj or {}).get(k) for k in ("stage", "classifiedBy", "stages")}))
        code, text, obj = sb.plan("F2", "--text", "리뷰", "--to", "report")
        fact("span.all keyword '리뷰' --to report -> stages [review, report]",
             code == 0 and (obj or {}).get("stages") == ["review", "report"] and (obj or {}).get("stage") == "review",
             json.dumps((obj or {}).get("stages")))


def check_span_order():
    """--to before the entry stage, or an unknown --to, is an input error: exit 2, a message, nothing written."""
    with Sandbox() as sb:
        for label, argv in (("stage", ["--stage", "review", "--to", "analyze"]),
                            ("keyword", ["--to", "analyze"]),
                            ("unknown", ["--stage", "review", "--to", "deploy"])):
            text_arg = ["--text", "리뷰"] if label == "keyword" else JAVA
            code, out, err = sb.route("plan", "--registry-in", HERE / "F2.json", *text_arg, *argv)
            fact(f"span.order[{label}] exit 2", code == 2, f"exit {code}")
            fact(f"span.order[{label}] stdout empty", out == "", out[:200])
            fact(f"span.order[{label}] stderr names --to", "[core:route]" in err and "--to" in err, err.strip()[-200:])
            fact(f"span.order[{label}] no route.json written",
                 not (sb.project / ".act" / "route" / "route.json").exists(), "written")


def check_span_schema():
    with Sandbox() as sb:
        code, text, obj = sb.plan("F2", *JAVA, "--stage", "analyze", "--to", "report")
        errs = schema_errors(obj, ROUTE_SCHEMA) if obj is not None else ["not JSON"]
        fact("span plan analyze -> report is valid route.v1", not errs, "; ".join(errs[:3]))
        fact("span plan text = json.dumps(sort_keys, indent=2, ensure_ascii=False) + LF",
             obj is not None and text == json.dumps(obj, sort_keys=True, ensure_ascii=False, indent=2) + "\n", "form")
        written = sb.project / ".act" / "route" / "route.json"
        code, text, obj = sb.plan("F2", *JAVA, "--to", "report", out=None)
        fact("span plan written route.json = stdout and valid route.v1",
             written.is_file() and written.read_bytes() == text.encode("utf-8") and not schema_errors(obj, ROUTE_SCHEMA),
             "missing or differs")
    bad = dict(obj or {})
    bad["stages"] = ["deploy"]
    fact("sentinel: an unknown stage in stages is invalid", bool(schema_errors(bad, ROUTE_SCHEMA)), "accepted")
    bad["stages"] = []
    fact("sentinel: an empty stages array is invalid", bool(schema_errors(bad, ROUTE_SCHEMA)), "accepted")


# ---- dispatch ------------------------------------------------------------------------------------------------------

CHECKS = {f"route.{n}": (lambda n=n: check_fixture(n)) for n in FCASES}
CHECKS.update({
    "route.F15": check_F15, "route.F16.control": check_F16_control, "route.F17": check_F17,
    "route.K0": check_K0, "route.K.items": check_K_items,
    "route.schema": check_schema, "route.max8": check_max8,
    "route.list.F1": lambda: check_list("F1"), "route.list.F2": lambda: check_list("F2"),
    "route.list.external": check_list_external,
    "route.degrade.review": lambda: check_degrade("review"), "route.degrade.security": lambda: check_degrade("security"),
    "det.twice": check_det_twice, "det.shuffle": check_det_shuffle, "det.nopath": check_det_nopath,
    "reg.enabled": check_reg_enabled, "reg.workflow": check_reg_workflow, "reg.hash": check_reg_hash,
    "reg.nogit": check_reg_nogit, "reg.cache": check_reg_cache, "reg.single": check_reg_single,
    "reg.fixtures": check_reg_fixtures, "reg.perf": check_reg_perf,
    "route.span.default": check_span_default, "route.span.all": check_span_all, "route.span.order": check_span_order,
    "route.span.schema": check_span_schema,
})
CHECKS.update({f"route.{k}": (lambda k=k: check_K(k)) for k in KCASES})


def main(argv):
    if argv == ["--list"]:
        print("\n".join(sorted(CHECKS)))
        return 0
    if len(argv) != 1 or argv[0] not in CHECKS:
        print(__doc__)
        return 2
    CHECKS[argv[0]]()
    ok = sum(1 for _, good, _ in RESULTS if good)
    bad = len(RESULTS) - ok
    for label, good, detail in RESULTS:
        print(f"ok {label}" if good else f"BAD {label} => {detail}")
    print(f"ROUTE ok={ok} bad={bad}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
