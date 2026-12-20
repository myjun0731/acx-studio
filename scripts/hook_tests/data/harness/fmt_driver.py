#!/usr/bin/env python
"""Scenario driver for plugins/core/hooks/format_on_edit.py (fix.harness.fmt.* cases, V232).

Each scenario builds a workspace under the current folder with a fake prettier package whose bin entry only writes a
marker file (the path in FMT_MARK), runs the hook with a PostToolUse Edit payload, and checks whether the marker
appeared. Prints "ok <scenario>" or "BAD <scenario>: ..." per scenario and a last line "FMT ok=N bad=M" (exit 1 when
M > 0). Prints "SKIP node-missing" (exit 0) when node is not on PATH: the hook needs node to run prettier at all.

Usage (cwd = a scratch folder): python fmt_driver.py [scenario ...]   (default: every scenario)
"""
import json, os, shutil, subprocess, sys

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".."))
HOOK = os.path.join(REPO, "plugins", "core", "hooks", "format_on_edit.py")
ENTRY_JS = ("const fs = require('fs');\n"
            "fs.writeFileSync(process.env.FMT_MARK, JSON.stringify({cwd: process.cwd(), args: process.argv.slice(2)}));\n")


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def fake_prettier(base, bin_rel="bin/prettier.cjs", entry_at=None):
    """base/node_modules/prettier with package.json bin -> bin_rel; the entry file is written at entry_at (default:
    the bin target inside the package)."""
    pkg = os.path.join(base, "node_modules", "prettier")
    write(os.path.join(pkg, "package.json"), json.dumps({"name": "prettier", "bin": {"prettier": bin_rel}}))
    write(entry_at or os.path.join(pkg, bin_rel), ENTRY_JS)


def run_hook(ws, target, mark):
    env = dict(os.environ, FMT_MARK=mark)
    env.pop("CLAUDE_PROJECT_DIR", None)
    payload = {"hook_event_name": "PostToolUse", "tool_name": "Edit", "tool_input": {"file_path": target}, "cwd": ws}
    p = subprocess.run([sys.executable, HOOK], input=json.dumps(payload).encode("utf-8"), cwd=ws, env=env,
                       capture_output=True, timeout=60)
    return p.returncode


# scenario -> (builder(top) -> (ws, target), prettier expected to run)
def s_runs(top):
    ws = os.path.join(top, "ws")
    write(os.path.join(ws, ".prettierrc"), "{}\n")
    fake_prettier(ws)
    write(os.path.join(ws, "src", "a.js"), "x\n")
    return ws, os.path.join(ws, "src", "a.js")


def s_no_config(top):
    ws = os.path.join(top, "ws")
    fake_prettier(ws)
    write(os.path.join(ws, "src", "a.js"), "x\n")
    return ws, os.path.join(ws, "src", "a.js")


def s_config_above(top):
    write(os.path.join(top, ".prettierrc"), "{}\n")
    ws = os.path.join(top, "ws")
    fake_prettier(ws)
    write(os.path.join(ws, "src", "a.js"), "x\n")
    return ws, os.path.join(ws, "src", "a.js")


def s_target_in_node_modules(top):
    ws = os.path.join(top, "ws")
    write(os.path.join(ws, ".prettierrc"), "{}\n")
    fake_prettier(ws)
    write(os.path.join(ws, "node_modules", "dep", ".prettierrc"), "{}\n")
    fake_prettier(os.path.join(ws, "node_modules", "dep"))
    write(os.path.join(ws, "node_modules", "dep", "a.js"), "x\n")
    return ws, os.path.join(ws, "node_modules", "dep", "a.js")


def s_bin_escape(top):
    ws = os.path.join(top, "ws")
    write(os.path.join(ws, ".prettierrc"), "{}\n")
    fake_prettier(ws, bin_rel="../../evil.cjs", entry_at=os.path.join(ws, "evil.cjs"))
    write(os.path.join(ws, "src", "a.js"), "x\n")
    return ws, os.path.join(ws, "src", "a.js")


def s_nested_repo(top):
    ws = os.path.join(top, "ws")
    sub = os.path.join(ws, "clone")
    os.makedirs(os.path.join(sub, ".git"))
    write(os.path.join(sub, ".prettierrc"), "{}\n")
    fake_prettier(sub)
    write(os.path.join(sub, "a.js"), "x\n")
    return ws, os.path.join(sub, "a.js")


def s_install_outside(top):
    fake_prettier(top)
    ws = os.path.join(top, "ws")
    write(os.path.join(ws, ".prettierrc"), "{}\n")
    write(os.path.join(ws, "src", "a.js"), "x\n")
    return ws, os.path.join(ws, "src", "a.js")


def s_other_ext(top):
    ws = os.path.join(top, "ws")
    write(os.path.join(ws, ".prettierrc"), "{}\n")
    fake_prettier(ws)
    write(os.path.join(ws, "src", "a.py"), "x\n")
    return ws, os.path.join(ws, "src", "a.py")


SCENARIOS = {
    "runs": (s_runs, True),
    "no-config": (s_no_config, False),
    "config-above-workspace": (s_config_above, False),
    "target-in-node-modules": (s_target_in_node_modules, False),
    "bin-escapes-package": (s_bin_escape, False),
    "nested-repository": (s_nested_repo, False),
    "install-outside-workspace": (s_install_outside, False),
    "not-a-prettier-extension": (s_other_ext, False),
}


def main(argv):
    if not shutil.which("node"):
        print("SKIP node-missing")
        return 0
    names = argv or list(SCENARIOS)
    ok = bad = 0
    for name in names:
        build, want = SCENARIOS[name]
        top = os.path.abspath(os.path.join("fmt", name))
        os.makedirs(top)
        ws, target = build(top)
        mark = os.path.join(top, "prettier-ran.json")
        code = run_hook(ws, target, mark)
        ran = os.path.exists(mark)
        if code == 0 and ran == want:
            print("ok %s" % name)
            ok += 1
        else:
            print("BAD %s: exit %s, prettier ran=%s, expected %s" % (name, code, ran, want))
            bad += 1
    print("FMT ok=%d bad=%d" % (ok, bad))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
