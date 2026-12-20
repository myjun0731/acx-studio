#!/usr/bin/env python
"""Hook test helper (act-prd-phase2 design 2.3, TASK-17): release.py pre-check 4.7 wiring without git or tags.

Every function returns a JSON-serialisable dict, so a pyfunc case judges it with expect.returns (partial match).
Zero dependencies (Python stdlib); imports only stdlib and scripts/release.py, at call time through importlib.

  release47(stage, neutral_rc, static_rc, ref="v0.0.0-dev.1")
                    {"calls": [[script, args..], ..], "errors": int, "warns": int, "restored": bool}
                    Runs release.precheck_neutral(stage, ref) with release.subprocess.run replaced by a fake that
                    records each call (script basename + its arguments) and returns neutral_rc for check_neutral.py,
                    static_rc for test_hooks.py. The fake is removed afterwards (restored = the original is back).
  import_ok()       {"mainCalled": bool} importing release.py (as module "release", not __main__) must not run main().
                    Any subprocess.run call or SystemExit during the import counts as main() having run.
"""
import importlib
import importlib.util
import os
import sys

SCRIPTS = os.path.dirname(os.path.abspath(__file__))
RELEASE_PY = os.path.join(SCRIPTS, "release.py")


class _Done:
    def __init__(self, returncode):
        self.returncode = returncode
        self.stdout = f"[fake] exit {returncode}\n"
        self.stderr = ""


class _Called(Exception):
    """Raised by the import spy when release.py tries to run a subprocess at import time."""


def _release():
    if SCRIPTS not in sys.path:
        sys.path.insert(0, SCRIPTS)
    return importlib.import_module("release")


def release47(stage, neutral_rc, static_rc, ref="v0.0.0-dev.1"):
    rel = _release()
    sp = rel.subprocess
    orig = sp.run
    calls = []

    def fake(argv, *a, **k):
        args = [str(x) for x in argv]
        if args and os.path.basename(args[0]).lower().startswith("python"):
            args = args[1:]
        script = os.path.basename(args[0]) if args else ""
        calls.append([script] + args[1:])
        if script == "check_neutral.py":
            return _Done(neutral_rc)
        if script == "test_hooks.py":
            return _Done(static_rc)
        return _Done(0)

    sp.run = fake
    try:
        errors, warns = rel.precheck_neutral(stage, ref)
    finally:
        sp.run = orig
    return {"calls": calls, "errors": len(errors), "warns": len(warns), "restored": sp.run is orig}


def import_ok():
    import subprocess as sp          # the same module object release.py binds
    orig_run, orig_argv = sp.run, sys.argv
    called = {"n": 0}

    def spy(*a, **k):
        called["n"] += 1
        raise _Called("subprocess.run during import")

    sp.run = spy
    sys.argv = ["release.py", "--stage", "dev-beta"]
    main_called = False
    try:
        spec = importlib.util.spec_from_file_location("release_import_probe", RELEASE_PY)
        mod = importlib.util.module_from_spec(spec)
        try:
            spec.loader.exec_module(mod)
        except (_Called, SystemExit):
            main_called = True
    finally:
        sp.run, sys.argv = orig_run, orig_argv
    return {"mainCalled": main_called or called["n"] > 0}
