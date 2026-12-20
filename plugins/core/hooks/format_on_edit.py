#!/usr/bin/env python
"""PostToolUse: auto-format the edited file, but only when the project is set up to use prettier.
- Runs only when a prettier config exists (.prettierrc*, prettier.config.*, or a "prettier" key in
  package.json) and the project has node_modules/prettier; otherwise it is a silent no-op.
- Uses the node_modules/prettier closest to the edited file (works in sub-packages and monorepos
  that differ from the session folder).
- The config is searched only inside the session workspace: a ~/.prettierrc or a "prettier" key in a package.json
  above the workspace does not make a project without its own config get formatted.
- Runs only when both the run folder and the edited file are inside the session workspace and outside
  node_modules, and no nested repository (a folder with .git) lies between them and the workspace: it never runs
  prettier from someone else's repository (a clone inside the workspace) or a dependency tree.
- prettier runs in the config folder (when it is inside the workspace), so a sub-package's .prettierignore applies
  even when prettier is hoisted to the monorepo root. The ignore files of the folder prettier is installed in (the
  monorepo root) keep applying as well: prettier 3 gets every existing .gitignore/.prettierignore of both folders as
  --ignore-path (each read relative to its own folder); prettier 2 and older, which take one ignore file, get the root
  .prettierignore when the config folder has none.
- stdin is read as UTF-8 bytes whatever the console code page is (non-ASCII paths on cp949 consoles).
- Runs prettier's JS entry point directly with node instead of npx (a .cmd shim), so no shell or
  cmd.exe is involved and characters such as & or | in a file name are not read as commands.
Safety: projects without a prettier config are never touched."""
import sys, json, os, subprocess, shutil

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

EXTS = {".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".json", ".css", ".scss", ".md", ".html", ".vue"}
CFG_NAMES = [".prettierrc", ".prettierrc.json", ".prettierrc.json5", ".prettierrc.yaml", ".prettierrc.yml",
             ".prettierrc.toml", ".prettierrc.js", ".prettierrc.cjs", ".prettierrc.mjs",
             ".prettierrc.ts", ".prettierrc.cts", ".prettierrc.mts",
             "prettier.config.js", "prettier.config.cjs", "prettier.config.mjs",
             "prettier.config.ts", "prettier.config.cts", "prettier.config.mts"]

def _pkg_has_prettier(d):
    try:
        with open(os.path.join(d, "package.json"), encoding="utf-8") as f:
            pkg = json.load(f)
        return isinstance(pkg, dict) and "prettier" in pkg
    except Exception:
        return False

def find_prettier_root(start, stop=None):
    """Return the closest ancestor directory that has a prettier config (None if there is none). With stop, the
    search never leaves that folder (a config above the workspace does not count)."""
    d = os.path.dirname(os.path.abspath(start))
    for _ in range(25):
        if stop is not None and not _inside(os.path.realpath(d), os.path.realpath(stop)):
            break
        if any(os.path.exists(os.path.join(d, n)) for n in CFG_NAMES) or _pkg_has_prettier(d):
            return d
        parent = os.path.dirname(d)
        if parent == d:
            break
        d = parent
    return None

def install_root(start, fallback):
    """Closest ancestor directory with prettier installed (node_modules/prettier); otherwise the config root."""
    d = os.path.dirname(os.path.abspath(start))
    for _ in range(25):
        if os.path.isdir(os.path.join(d, "node_modules", "prettier")):
            return d
        parent = os.path.dirname(d)
        if parent == d:
            break
        d = parent
    return fallback

def _inside(child, parent):
    try:
        return os.path.commonpath([os.path.normcase(child), os.path.normcase(parent)]) == os.path.normcase(parent)
    except ValueError:  # different drive
        return False

def _nested_repo(p, ws):
    """True when a folder from p (a folder) up to but not including ws holds .git (a nested repository or clone)."""
    d = p
    for _ in range(64):
        if os.path.normcase(d) == os.path.normcase(ws) or not _inside(d, ws):
            return False
        if os.path.lexists(os.path.join(d, ".git")):
            return True
        parent = os.path.dirname(d)
        if parent == d:
            return False
        d = parent
    return True

def trusted_run_dir(path, root, workspace):
    """Folder to run prettier in. Its node_modules/prettier code gets executed, so only a folder inside the
    session workspace and outside node_modules (someone else's package tree) is allowed: editing a file in a
    downloaded repository or a dependency must not run the prettier code inside it. None (no formatting)
    when the conditions are not met."""
    ws = os.path.realpath(workspace)
    run_dir = os.path.realpath(install_root(path, root))
    target = os.path.realpath(path)
    for p in (run_dir, target):
        if not _inside(p, ws):
            return None
        rel = os.path.relpath(p, ws)
        if "node_modules" in rel.replace("\\", "/").split("/"):
            return None
    if _nested_repo(run_dir, ws) or _nested_repo(os.path.dirname(target), ws):
        return None
    return run_dir

def work_dir(root, run_dir, workspace):
    """Folder prettier runs in: the config folder when it is inside the workspace (its .prettierignore applies),
    else run_dir."""
    r = os.path.realpath(root)
    return r if _inside(r, os.path.realpath(workspace)) else run_dir

IGNORE_NAMES = (".gitignore", ".prettierignore")

def prettier_major(run_dir):
    """Major version of run_dir/node_modules/prettier (0 when unknown)."""
    try:
        with open(os.path.join(run_dir, "node_modules", "prettier", "package.json"), encoding="utf-8") as f:
            v = json.load(f).get("version")
        return int(str(v).split(".", 1)[0])
    except Exception:
        return 0

def ignore_args(cwd, run_dir, major):
    """--ignore-path arguments so the ignore files of both the run folder (cwd, prettier's default) and run_dir (where
    prettier is installed, the monorepo root) apply. prettier 3 accepts several and reads ./.gitignore and
    ./.prettierignore by default, so all existing ones are listed; older versions take one .prettierignore."""
    if os.path.normcase(cwd) == os.path.normcase(run_dir):
        return []                         # prettier's own defaults already read cwd's ignore files
    if major >= 3:
        files = [os.path.join(d, n) for d in (cwd, run_dir) for n in IGNORE_NAMES if os.path.isfile(os.path.join(d, n))]
        return [a for f in files for a in ("--ignore-path", f)]
    if os.path.isfile(os.path.join(cwd, ".prettierignore")):
        return []
    f = os.path.join(run_dir, ".prettierignore")
    return ["--ignore-path", f] if os.path.isfile(f) else []

def prettier_entry(run_dir):
    """JS entry point named by the package.json bin of run_dir/node_modules/prettier. None if it points outside the package folder."""
    pkg_dir = os.path.realpath(os.path.join(run_dir, "node_modules", "prettier"))
    try:
        with open(os.path.join(pkg_dir, "package.json"), encoding="utf-8") as f:
            pkg = json.load(f)
    except Exception:
        return None
    b = pkg.get("bin") if isinstance(pkg, dict) else None
    rel = b if isinstance(b, str) else (b.get("prettier") if isinstance(b, dict) else None)
    if not isinstance(rel, str) or not rel:
        return None
    entry = os.path.realpath(os.path.join(pkg_dir, rel))
    if not _inside(entry, pkg_dir) or not os.path.isfile(entry):
        return None
    return entry

def main():
    try:
        data = json.loads(sys.stdin.buffer.read().decode("utf-8", "replace"))
    except Exception:
        sys.exit(0)
    if not isinstance(data, dict):
        sys.exit(0)
    ti = data.get("tool_input") or {}
    if not isinstance(ti, dict):
        sys.exit(0)
    path = ti.get("file_path") or ""
    if not isinstance(path, str):
        sys.exit(0)
    if not path or not os.path.isfile(path):
        sys.exit(0)
    if os.path.splitext(path)[1].lower() not in EXTS:
        sys.exit(0)
    ws = data.get("cwd") if isinstance(data.get("cwd"), str) and data.get("cwd") else os.getcwd()
    root = find_prettier_root(path, ws)
    if not root:
        sys.exit(0)
    run_dir = trusted_run_dir(path, root, ws)
    if not run_dir:
        sys.exit(0)
    entry = prettier_entry(run_dir)
    node = shutil.which("node")
    if not entry or not node or not node.lower().endswith(("node", "node.exe")):
        sys.exit(0)
    try:
        # Run prettier's entry point directly with node, not through npx (a .cmd shim). On Windows cmd.exe
        # re-parses a .cmd file's arguments, so characters such as & or | in a file name could be injected as
        # commands (the BatBadBut class of bugs).
        cwd = work_dir(root, run_dir, ws)
        subprocess.run([node, entry, "--write"] + ignore_args(cwd, run_dir, prettier_major(run_dir))
                       + [os.path.realpath(path)], cwd=cwd, capture_output=True, timeout=30, shell=False)
    except Exception:
        pass
    sys.exit(0)

if __name__ == "__main__":
    main()
