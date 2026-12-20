#!/usr/bin/env python
"""Generator of the router fixture registries (scripts/hook_tests/data/route/*.json, TC-20~TC-22, B6c-03).

AC-013-1: every fixture differs from the others only in its install set, and every one is made by the same registry
generator the router uses (`route.py registry --from-list`). This script writes one synthetic plugin tree (frontmatter
tags/tools, workflow meta tags) to a temporary folder, writes a `claude plugin list --json` copy per fixture that
enables only that fixture's plugins, runs route.py registry on it and keeps the act-registry.v1 output here.
The shuffle-<seed>.json files are F2.json with `entries` shuffled by random.Random(seed) (TC-22 (2)).

The element names mirror the act roster defaults (plugins/core/data/roster.json). The external marketplaces are
synthetic (x-review, y-review, x-qa); no fixture names an organization or a customer (AC-024-2).

Usage (cwd = repository root)
  python scripts/hook_tests/data/route/make_fixtures.py            # (re)write the fixtures
  python scripts/hook_tests/data/route/make_fixtures.py --check    # exit 1 when a committed fixture differs
Standard library only; every open() uses encoding="utf-8".
"""
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
ROUTE = REPO / "plugins" / "core" / "skills" / "route" / "route.py"
VERSION = "1.0.0"
OFFICIAL = "claude-plugins-official"

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass

# (kind, name, tags, tools) ; tools None = the frontmatter has no tools key (the agent inherits every tool)
RO = ["Read", "Grep", "Glob"]
RW = ["Read", "Write", "Edit", "Bash", "Grep", "Glob"]
PLUGINS = {
    # foundation
    ("core", "acx-studio"): [("skill", "route", [], None)],
    ("sdlc", "acx-studio"): [("skill", "pipeline", [], None), ("skill", "retro", ["docs"], None)]
    + [("workflow", w, [], None) for w in ("analyze", "design", "implement", "test", "review", "report", "deliver")],
    # role plugins
    ("research", "acx-studio"): [("workflow", "impact-analysis", [], None), ("workflow", "codebase-map", [], None),
                          ("skill", "search-first", [], None)],
    ("arch", "acx-studio"): [("agent", "architect", [], RO), ("workflow", "design-approaches", [], None)],
    ("build", "acx-studio"): [("agent", "build-error-resolver", [], RW)],
    ("qa", "acx-studio"): [("agent", "test-automator", [], None), ("workflow", "test-coverage-boost", [], None)],
    ("review", "acx-studio"): [("workflow", "review-changes", [], None), ("workflow", "pre-merge-gate", [], None)],
    ("docs", "acx-studio"): [("agent", "doc-updater", [], RW)],
    # object / stack / domain plugins
    ("security", "acx-studio"): [("agent", "security-reviewer", ["review"], RW)],
    ("data-db", "acx-studio"): [("agent", "sql-pro", [], RO), ("agent", "database-architect", [], RO),
                         ("workflow", "sql-db-audit", [], None), ("workflow", "migration-verify", [], None)],
    ("lang-toolkit", "acx-studio"): [("agent", "java-reviewer", ["review"], RO + ["Bash"]),
                              ("agent", "java-build-resolver", ["build"], RW),
                              ("agent", "typescript-reviewer", ["review"], RO + ["Bash"]),
                              ("agent", "python-reviewer", ["review"], RO + ["Bash"]),
                              ("agent", "go-reviewer", ["review"], RO + ["Bash"]),
                              ("agent", "go-build-resolver", ["build"], RW),
                              ("agent", "kotlin-build-resolver", ["build"], RW)],
    ("web-frontend", "acx-studio"): [("agent", "react-reviewer", ["review"], RO), ("agent", "vue-reviewer", ["review"], RO),
                              ("agent", "react-build-resolver", ["build"], RW)],
    ("mobile", "acx-studio"): [("agent", "flutter-reviewer", ["review"], RO), ("agent", "dart-build-resolver", ["build"], RW)],
    ("agentic", "acx-studio"): [("skill", "agent-eval", [], None)],
    ("design-eng", "acx-studio"): [], ("overkill", "acx-studio"): [], ("recursive-research", "acx-studio"): [],
    ("infra-devops", "acx-studio"): [], ("web3", "acx-studio"): [], ("ml", "acx-studio"): [], ("media-docs", "acx-studio"): [],
    # official plugins installed with allinone
    ("pr-review-toolkit", OFFICIAL): [("agent", "code-reviewer", [], RO), ("agent", "silent-failure-hunter", [], RO)],
    ("feature-dev", OFFICIAL): [("agent", "code-architect", [], RO), ("agent", "code-explorer", [], RO)],
    ("code-modernization", OFFICIAL): [], ("security-guidance", OFFICIAL): [], ("jdtls-lsp", OFFICIAL): [],
    ("context7", OFFICIAL): [], ("playwright", OFFICIAL): [], ("skill-creator", OFFICIAL): [],
    # synthetic external marketplaces (REQ-104 trust fixtures)
    ("x-review", "x-review"): [("agent", "java-auditor", ["review", "java"], RO)],
    ("y-review", "y-review"): [("agent", "java-auditor", ["review", "java"], RO)],
    ("x-qa", "x-qa"): [("agent", "test-writer", ["qa", "test"], ["Read", "Write"])],
}
# F13 adds a review workflow to x-review: a second copy of that plugin with the extra element
PLUGINS[("x-review+wf", "x-review")] = PLUGINS[("x-review", "x-review")] + [
    ("workflow", "review-changes-digest", ["review"], None)]
# max8: one slot with 12 matching candidates (analyze.impact/workflow, nameAny "impact")
PLUGINS[("research+12", "acx-studio")] = PLUGINS[("research", "acx-studio")] + [
    ("workflow", "impact-%02d" % i, [], None) for i in range(1, 12)]

ALLINONE = ["core", "design-eng", "overkill", "recursive-research", "agentic", "sdlc", "lang-toolkit", "security",
            "data-db", "web-frontend", "mobile", "infra-devops", "web3", "ml", "media-docs", "qa", "research", "arch",
            "build", "review", "docs"]
ALLINONE_OFFICIAL = ["pr-review-toolkit", "feature-dev", "code-modernization", "security-guidance", "jdtls-lsp",
                     "context7", "playwright", "skill-creator"]


def _key(name):
    for (p, m) in PLUGINS:
        if p == name:
            return (p, m)
    raise SystemExit(f"[route-fixtures] unknown plugin {name}")


def _f2():
    return ALLINONE + ALLINONE_OFFICIAL


# fixture -> install set (spec names; "a+b" = the variant tree of plugin a)
FIXTURES = {
    "F1": ["core", "sdlc", "review"],
    "F2": _f2(),
    "F2-noreview": [p for p in _f2() if p != "review"],
    "F2-nosec": [p for p in _f2() if p != "security"],
    "F3": _f2() + ["x-review"],
    "F5": ["core", "sdlc", "review", "x-review", "y-review"],
    "F6": ["core", "sdlc", "research"],
    "F7": ["core", "sdlc"],
    "F8": ["core", "sdlc", "build", "lang-toolkit"],
    "F9": ["core", "sdlc", "build"],
    "F10": ["core", "sdlc", "qa"],
    "F13": _f2() + ["x-review+wf"],
    "F14": ["core", "sdlc", "review", "x-review"],
    "F16": ["core", "sdlc", "x-qa"],
    "max12": ["core", "sdlc", "research+12"],
}
SHUFFLE_SEEDS = (1, 2, 3)


def dumps(obj):
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, indent=2) + "\n"


def _write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def _frontmatter(name, tags, tools):
    lines = ["---", f"name: {name}", "description: router fixture element"]
    if tags:
        lines.append("tags: [" + ", ".join(tags) + "]")
    if tools is not None:
        lines.append("tools: " + ", ".join(tools))
    return "\n".join(lines + ["---", "", "Fixture body.", ""])


def materialize(src):
    """Write every spec plugin to src/<marketplace>/<spec name>/ and return {spec name: folder}."""
    dirs = {}
    for (spec, mkt), elements in PLUGINS.items():
        d = src / mkt / spec.replace("+", "_")
        d.mkdir(parents=True, exist_ok=True)
        for kind, name, tags, tools in elements:
            if kind == "skill":
                _write(d / "skills" / name / "SKILL.md", _frontmatter(name, tags, tools))
            elif kind == "agent":
                _write(d / "agents" / f"{name}.md", _frontmatter(name, tags, tools))
            elif kind == "workflow":
                tag_js = ", ".join(f"'{t}'" for t in tags)
                _write(d / "workflows" / f"{name}.js",
                       f"export const meta = {{\n  name: '{name}',\n  description: 'router fixture workflow',\n"
                       f"  tags: [{tag_js}],\n}}\n\nreturn {{ status: 'ok' }}\n")
        dirs[spec] = d
    return dirs


def build(out_dir):
    """Generate every fixture into out_dir. Returns the written file names."""
    written = []
    with tempfile.TemporaryDirectory(prefix="route-fixtures-") as tmp:
        tmp = Path(tmp)
        dirs = materialize(tmp / "src")
        project = tmp / "project"
        project.mkdir()
        env = dict(os.environ)
        env["CLAUDE_CONFIG_DIR"] = str(tmp / "config")
        for name, members in FIXTURES.items():
            items = []
            for spec in members:
                plugin, mkt = _key(spec)
                items.append({"id": f"{plugin.split('+')[0]}@{mkt}", "version": VERSION, "enabled": True,
                              "scope": "user", "installPath": os.path.relpath(dirs[spec], tmp)})
            listing = tmp / f"list-{name}.json"
            _write(listing, dumps(items))
            out = tmp / "out" / f"{name}.json"
            p = subprocess.run([sys.executable, str(ROUTE), "registry", "--from-list", str(listing), "--out", str(out),
                                "--project", str(project)], capture_output=True, env=env)
            if p.returncode != 0:
                raise SystemExit(f"[route-fixtures] registry failed for {name}: "
                                 f"{p.stderr.decode('utf-8', 'replace').strip()}")
            text = out.read_text(encoding="utf-8")
            _write(out_dir / f"{name}.json", text)
            written.append(f"{name}.json")
        f2 = json.loads((out_dir / "F2.json").read_text(encoding="utf-8"))
        for seed in SHUFFLE_SEEDS:
            reg = dict(f2)
            entries = list(f2["entries"])
            random.Random(seed).shuffle(entries)
            reg["entries"] = entries
            _write(out_dir / f"shuffle-{seed}.json", json.dumps(reg, ensure_ascii=False, indent=2) + "\n")
            written.append(f"shuffle-{seed}.json")
    return written


def main(argv):
    if argv and argv[0] not in ("--check",):
        print(__doc__)
        return 2
    if not argv:
        names = build(HERE)
        print(f"[route-fixtures] wrote {len(names)} files")
        return 0
    with tempfile.TemporaryDirectory(prefix="route-fixtures-check-") as tmp:
        names = build(Path(tmp))
        bad = []
        for n in names:
            mine = (HERE / n).read_bytes() if (HERE / n).is_file() else None
            if mine != (Path(tmp) / n).read_bytes():
                bad.append(n)
    for n in bad:
        print(f"BAD stale fixture {n}")
    print(f"[route-fixtures] checked {len(names)} stale {len(bad)}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
