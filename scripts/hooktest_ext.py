#!/usr/bin/env python
"""Hook test harness extension kinds (hooktest ext bundle): schema, pyfunc, fault, concurrent, bench.

Loaded by scripts/test_hooks.py (kind loader contract): KINDS[name](case, ctx) -> (passed, failure description) and
SELF_TEST (a passing and a must-fail case per kind) for `--self-test --kinds ext`. Zero dependencies (Python stdlib),
outside the plugin payloads. Execution errors raise HarnessError-like exceptions (never a tripped sentinel).

Kinds
  schema      validate an instance against a JSON schema with a mini validator; expect {"valid": bool}.
              Supported keywords only; any other keyword is a schema error (no silent pass).
  pyfunc      call module.func in a child driver process (sys.path: plugins/runguard/hooks, scripts, <ROOT>);
              args/kwargs, {"$caps": {...}} placeholders, caps (rg_caps overrides), patch
              ("raise:<Exc>:<n>" | "time:<epoch>" | "value:<json>"); expect returns (partial) | returnsExact
              (exact JSON equality) | raises | signature. returns {} is refused (it matches any object). A raise that
              the expect did not ask for is an execution error (never a sentinel trip or an xfail), unless the
              case's skipWhen matches "raised <Exception>: <message>" (then the case is SKIP).
  fault       copy the plugin (default plugins/runguard, or pluginSrc) into <CASE>/plugin, overwrite substitute files
              with stubs, append caps lines to the copy's hooks/rg_caps.py, then run a hook or steps on the copy.
  concurrent  procs x iterations of a hook step or argv in parallel; count act event/spill lines; expect linesTotal,
              perSessionLines, allJson, seqUnique, seqMonotonicInEvents, exitAll. One automatic rerun in a fresh case
              directory when the case runs past timeoutSec.
  bench       median/p95 of a hook target against a baseline argv (B) and a calibration argv (C); FAIL when
              (median - B) > max(medianMaxOverBaselineMs, calibFactor * (C - B)), WARN when (p95 - B) > p95WarnOverBaselineMs.
"""
import copy, hashlib, json, math, os, re, shutil, statistics, subprocess, sys, threading, time
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
SCRIPTS = Path(__file__).resolve().parent
PLUGIN_SRC = REPO / "plugins" / "runguard"
HOOKS_DIR = PLUGIN_SRC / "hooks"
PYFUNC_TIMEOUT = 60
PROC_TIMEOUT = 15          # hook timeout 10 + 5
CASE_TIMEOUT = 180
BENCH_REPS = 23
BENCH_WARMUP = 3
STDLIB_ALLOWED = ("sys", "os", "json", "re", "hashlib", "time", "datetime", "unicodedata", "shlex", "tempfile", "errno",
                  "stat", "ntpath", "posixpath")


class HarnessError(Exception):
    """Execution error (not a comparison failure). The core reports it as FAIL error: ... and never as a sentinel trip."""


def _harness_error():
    """Use the core's HarnessError when the core is loaded so its handler reports it the same way."""
    for name in ("__main__", "test_hooks"):
        mod = sys.modules.get(name)
        exc = getattr(mod, "HarnessError", None)
        if isinstance(exc, type) and issubclass(exc, Exception):
            return exc
    return HarnessError


def _fail(msg):
    raise _harness_error()(msg)


class SkipCase(Exception):
    """The case cannot run here (its skipWhen matched); the core reports it as SKIP."""


def _skip_check(case, text):
    """Raise the core's SkipCase (or this module's) when case["skipWhen"] is found in text."""
    pat = case.get("skipWhen")
    if pat is None:
        return
    if not isinstance(pat, str) or not pat:
        _fail("skipWhen must be a non-empty regex string")
    m = re.search(pat, text or "", re.M)
    if not m:
        return
    exc = SkipCase
    for name in ("__main__", "test_hooks"):
        cand = getattr(sys.modules.get(name), "SkipCase", None)
        if isinstance(cand, type) and issubclass(cand, Exception):
            exc = cand
            break
    raise exc(m.group(0).strip()[:120] or pat)


def session_key(session_id):
    """Same rule as test_hooks.session_key (sessions/<sk>/ directory name)."""
    return hashlib.sha1(str(session_id).encode("utf-8")).hexdigest()[:16]


def _resolve(ctx, p, base):
    """Token-substituted path; relative paths resolve against base (repo or root)."""
    p = ctx["subst"](p)
    return p if os.path.isabs(p) else os.path.join(str(base), p)


def _check_unknown(expect, allowed):
    unknown = set(expect or {}) - set(allowed)
    return f"unknown expect keys {sorted(unknown)}" if unknown else ""


def _py(argv):
    argv = [str(a) for a in argv]
    if argv and argv[0] in ("python", "python3"):
        argv[0] = sys.executable
    return argv


# ---------------------------------------------------------------- schema

SCHEMA_KEYWORDS = {"$schema", "$id", "title", "description", "type", "required", "properties", "additionalProperties",
                   "enum", "const", "pattern", "minLength", "maxLength", "minimum", "maximum", "items", "minItems",
                   "maxItems", "anyOf"}
SCHEMA_TYPES = {"object", "array", "string", "number", "integer", "boolean", "null"}


def schema_problems(schema, where="#"):
    """Unsupported keywords or malformed values anywhere in the schema (empty = usable)."""
    out = []
    if not isinstance(schema, dict):
        return [f"{where}: schema must be an object"]
    for k in schema:
        if k not in SCHEMA_KEYWORDS:
            out.append(f"{where}: unsupported keyword {k!r}")
    t = schema.get("type")
    if t is not None:
        ts = t if isinstance(t, list) else [t]
        bad = [x for x in ts if x not in SCHEMA_TYPES]
        if bad or not ts:
            out.append(f"{where}/type: bad type {t!r}")
    if "additionalProperties" in schema and not isinstance(schema["additionalProperties"], bool):
        out.append(f"{where}/additionalProperties: only true/false is supported")
    if "required" in schema and not (isinstance(schema["required"], list)
                                     and all(isinstance(x, str) for x in schema["required"])):
        out.append(f"{where}/required: must be a list of strings")
    if "enum" in schema and not isinstance(schema["enum"], list):
        out.append(f"{where}/enum: must be a list")
    if "pattern" in schema:
        try:
            re.compile(schema["pattern"])
        except (re.error, TypeError) as e:
            out.append(f"{where}/pattern: {e}")
    for k in ("minLength", "maxLength", "minItems", "maxItems"):
        if k in schema and (type(schema[k]) is not int or schema[k] < 0):
            out.append(f"{where}/{k}: must be a non-negative integer")
    for k in ("minimum", "maximum"):
        if k in schema and (isinstance(schema[k], bool) or not isinstance(schema[k], (int, float))):
            out.append(f"{where}/{k}: must be a number")
    props = schema.get("properties")
    if props is not None:
        if not isinstance(props, dict):
            out.append(f"{where}/properties: must be an object")
        else:
            for name, sub in props.items():
                out += schema_problems(sub, f"{where}/properties/{name}")
    if "items" in schema:
        out += schema_problems(schema["items"], f"{where}/items")
    if "anyOf" in schema:
        alts = schema["anyOf"]
        if not isinstance(alts, list) or not alts:
            out.append(f"{where}/anyOf: must be a non-empty list")
        else:
            for i, sub in enumerate(alts):
                out += schema_problems(sub, f"{where}/anyOf/{i}")
    return out


def _is_type(v, t):
    if t == "object":
        return isinstance(v, dict)
    if t == "array":
        return isinstance(v, list)
    if t == "string":
        return isinstance(v, str)
    if t == "boolean":
        return isinstance(v, bool)
    if t == "null":
        return v is None
    if isinstance(v, bool):
        return False
    if t == "integer":
        return isinstance(v, int) or (isinstance(v, float) and v.is_integer())
    if t == "number":
        return isinstance(v, (int, float))
    return False


def json_equal(a, b):
    """JSON equality: true != 1, 1 == 1.0, deep for objects and arrays."""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a == b
    if isinstance(a, dict) and isinstance(b, dict):
        return set(a) == set(b) and all(json_equal(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(json_equal(x, y) for x, y in zip(a, b))
    return type(a) is type(b) and a == b


def validate(inst, schema, where="$"):
    """Instance errors against a schema that passed schema_problems (empty = valid)."""
    errs = []
    t = schema.get("type")
    if t is not None:
        ts = t if isinstance(t, list) else [t]
        if not any(_is_type(inst, x) for x in ts):
            return [f"{where}: type {type(inst).__name__} is not {t}"]
    if "const" in schema and not json_equal(inst, schema["const"]):
        errs.append(f"{where}: != const {schema['const']!r}")
    if "enum" in schema and not any(json_equal(inst, e) for e in schema["enum"]):
        errs.append(f"{where}: {inst!r} not in enum")
    if isinstance(inst, str):
        if "minLength" in schema and len(inst) < schema["minLength"]:
            errs.append(f"{where}: length {len(inst)} < minLength {schema['minLength']}")
        if "maxLength" in schema and len(inst) > schema["maxLength"]:
            errs.append(f"{where}: length {len(inst)} > maxLength {schema['maxLength']}")
        if "pattern" in schema and not re.search(schema["pattern"], inst):
            errs.append(f"{where}: !~ pattern {schema['pattern']}")
    if isinstance(inst, (int, float)) and not isinstance(inst, bool):
        if "minimum" in schema and inst < schema["minimum"]:
            errs.append(f"{where}: {inst} < minimum {schema['minimum']}")
        if "maximum" in schema and inst > schema["maximum"]:
            errs.append(f"{where}: {inst} > maximum {schema['maximum']}")
    if isinstance(inst, dict):
        for k in schema.get("required") or []:
            if k not in inst:
                errs.append(f"{where}: required {k!r} missing")
        props = schema.get("properties") or {}
        for k, v in inst.items():
            if k in props:
                errs += validate(v, props[k], f"{where}.{k}")
            elif schema.get("additionalProperties") is False:
                errs.append(f"{where}: additional property {k!r}")
    if isinstance(inst, list):
        if "minItems" in schema and len(inst) < schema["minItems"]:
            errs.append(f"{where}: {len(inst)} items < minItems {schema['minItems']}")
        if "maxItems" in schema and len(inst) > schema["maxItems"]:
            errs.append(f"{where}: {len(inst)} items > maxItems {schema['maxItems']}")
        if "items" in schema:
            for i, v in enumerate(inst):
                errs += validate(v, schema["items"], f"{where}[{i}]")
    if "anyOf" in schema:
        alt_errs = [validate(inst, sub, where) for sub in schema["anyOf"]]
        if all(alt_errs):
            errs.append(f"{where}: matches no anyOf branch ({'; '.join(e[0] for e in alt_errs)})")
    return errs


def _load_json_ref(ref, ctx, what):
    if isinstance(ref, str):
        p = _resolve(ctx, ref, REPO)
        try:
            with open(p, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError) as e:
            _fail(f"cannot read {what} {ref}: {e}")
    if isinstance(ref, (dict, list)) or ref is None or isinstance(ref, (bool, int, float)):
        return ctx["subst"](ref)
    _fail(f"{what} must be a path or a JSON value")


def kind_schema(case, ctx):
    if "schema" not in case or "instance" not in case:
        _fail("schema needs 'schema' and 'instance'")
    expect = case.get("expect") or {}
    bad = _check_unknown(expect, {"valid"})
    if bad:
        return (False, bad)
    if not isinstance(expect.get("valid"), bool):
        _fail("schema needs expect.valid true|false")
    schema = case["schema"]
    schema = _load_json_ref(schema, ctx, "schema") if isinstance(schema, str) else schema
    problems = schema_problems(schema)
    if problems:
        _fail("schema error: " + "; ".join(problems[:3]))
    inst = _load_json_ref(case["instance"], ctx, "instance")
    errs = validate(inst, schema)
    if expect["valid"] and errs:
        return (False, "invalid, expected valid: " + "; ".join(errs[:3]))
    if not expect["valid"] and not errs:
        return (False, "valid, expected invalid")
    return (True, "")


# ---------------------------------------------------------------- pyfunc

PYFUNC_DRIVER = r'''
import builtins, importlib, json, sys, traceback
spec = json.loads(sys.stdin.buffer.read().decode("utf-8"))
for p in reversed(spec["path"]):
    sys.path.insert(0, p)
out = {}

def write(obj):
    def default(o):
        if isinstance(o, (set, frozenset)):
            try:
                return sorted(o)
            except TypeError:
                return [repr(x) for x in o]
        if isinstance(o, bytes):
            return o.decode("utf-8", "replace")
        return repr(o)
    with open(spec["out"], "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, default=default)

def resolve(dotted):
    parts = dotted.split(".")
    for i in range(len(parts), 0, -1):
        try:
            obj = importlib.import_module(".".join(parts[:i]))
        except ImportError:
            continue
        for a in parts[i:]:
            obj = getattr(obj, a)
        return obj
    raise ImportError(dotted)

def owner_attr(dotted):
    head, _, attr = dotted.rpartition(".")
    if not head or not attr:
        raise ValueError("patch target must be <module>.<attr>: " + dotted)
    return resolve(head), attr

def exc_class(name):
    obj = getattr(builtins, name, None)
    if obj is None and "." in name:
        obj = resolve(name)
    if not (isinstance(obj, type) and issubclass(obj, BaseException)):
        raise ValueError("unknown exception " + name)
    return obj

try:
    caps_mod = None
    if spec.get("caps") is not None or spec.get("needCaps"):
        import rg_caps as caps_mod
        for k, v in (spec.get("caps") or {}).items():
            setattr(caps_mod, k, v)

    def fill(o):
        if isinstance(o, dict):
            if set(o) == {"$caps"} and isinstance(o["$caps"], dict):
                d = dict(caps_mod.as_dict())
                d.update(o["$caps"])
                return d
            return {k: fill(v) for k, v in o.items()}
        if isinstance(o, list):
            return [fill(x) for x in o]
        return o

    args, kwargs = fill(spec.get("args") or []), fill(spec.get("kwargs") or {})
    mod = importlib.import_module(spec["module"])
    func = mod
    for a in spec["func"].split("."):
        func = getattr(func, a)
except Exception as e:
    write({"setup": "%s: %s" % (type(e).__name__, e)})
    sys.exit(0)

if spec.get("signature"):
    code = getattr(func, "__code__", None)
    if code is None:
        write({"setup": "no __code__ (not a Python function): " + spec["func"]})
    else:
        write({"signature": list(code.co_varnames[:code.co_argcount])})
    sys.exit(0)

saved, calls = [], {}
try:
    for target, how in (spec.get("patch") or {}).items():
        owner, attr = owner_attr(target)
        orig = getattr(owner, attr)
        saved.append((owner, attr, orig))
        kind, _, rest = how.partition(":")
        calls[target] = 0
        if kind == "raise":
            ename, _, n = rest.rpartition(":")
            if not ename:
                ename, n = rest, "1"
            exc, limit = exc_class(ename), int(n)
            def make(target=target, orig=orig, exc=exc, limit=limit):
                def stub(*a, **k):
                    calls[target] += 1
                    if calls[target] <= limit:
                        raise exc("hooktest patch %s #%d" % (target, calls[target]))
                    return orig(*a, **k)
                return stub
            setattr(owner, attr, make())
        elif kind == "time":
            epoch = float(rest)
            def make_t(target=target, epoch=epoch):
                def stub(*a, **k):
                    calls[target] += 1
                    return epoch
                return stub
            setattr(owner, attr, make_t())
        elif kind == "value":
            setattr(owner, attr, json.loads(rest))
        else:
            raise ValueError("patch must be raise:<Exc>:<n> | time:<epoch> | value:<json>: " + how)
except Exception as e:
    for owner, attr, orig in reversed(saved):
        setattr(owner, attr, orig)
    write({"setup": "patch %s: %s" % (type(e).__name__, e)})
    sys.exit(0)

try:
    out["returns"] = func(*args, **kwargs)
except BaseException as e:
    out["raised"] = type(e).__name__
    out["mro"] = [c.__name__ for c in type(e).__mro__]
    out["message"] = str(e)[:300]
    tb = traceback.extract_tb(e.__traceback__)
    if tb:
        out["where"] = "%s:%d" % (tb[-1].filename.replace("\\", "/").rsplit("/", 1)[-1], tb[-1].lineno)
finally:
    for owner, attr, orig in reversed(saved):
        setattr(owner, attr, orig)
out["patchCalls"] = calls
write(out)
'''


def partial_match(want, got, where="returns"):
    """want is a JSON pattern: objects match as subsets, arrays elementwise with the same length, scalars exactly."""
    if isinstance(want, dict):
        if not isinstance(got, dict):
            return [f"{where}: {got!r} is not an object"]
        errs = []
        for k, v in want.items():
            if k not in got:
                errs.append(f"{where}.{k} missing")
            else:
                errs += partial_match(v, got[k], f"{where}.{k}")
        return errs
    if isinstance(want, list):
        if not isinstance(got, list) or len(got) != len(want):
            return [f"{where}: {got!r} != {want!r}"]
        errs = []
        for i, (w, g) in enumerate(zip(want, got)):
            errs += partial_match(w, g, f"{where}[{i}]")
        return errs
    return [] if json_equal(want, got) else [f"{where}: {got!r} != {want!r}"]


def _needs_caps(o):
    if isinstance(o, dict):
        return set(o) == {"$caps"} or any(_needs_caps(v) for v in o.values())
    if isinstance(o, list):
        return any(_needs_caps(x) for x in o)
    return False


def kind_pyfunc(case, ctx):
    module, func = case.get("module"), case.get("func")
    if not isinstance(module, str) or not module or not isinstance(func, str) or not func:
        _fail("pyfunc needs 'module' and 'func'")
    expect = case.get("expect") or {}
    bad = _check_unknown(expect, {"returns", "returnsExact", "raises", "signature"})
    if bad:
        return (False, bad)
    if sum(k in expect for k in ("returns", "returnsExact", "raises")) > 1:
        _fail("pyfunc expect takes one of returns, returnsExact or raises")
    if expect.get("returns") == {}:
        _fail("pyfunc expect.returns {} matches any object; use returnsExact {} for an empty result")
    patch = case.get("patch") or {}
    if not isinstance(patch, dict) or not all(isinstance(v, str) for v in patch.values()):
        _fail("pyfunc patch must be {\"<module>.<attr>\": \"raise:<Exc>:<n>|time:<epoch>|value:<json>\"}")
    caps = case.get("caps")
    if caps is not None and not isinstance(caps, dict):
        _fail("pyfunc caps must be an object")
    args, kwargs = ctx["subst"](case.get("args") or []), ctx["subst"](case.get("kwargs") or {})
    if not isinstance(args, list) or not isinstance(kwargs, dict):
        _fail("pyfunc args must be a list and kwargs an object")
    out_path = os.path.join(ctx["case_dir"], "pyfunc-out.json")
    spec = {"path": [str(HOOKS_DIR), str(SCRIPTS), ctx["root"]], "module": module, "func": func,
            "args": args, "kwargs": kwargs, "caps": caps, "needCaps": _needs_caps([args, kwargs]),
            "patch": ctx["subst"](patch), "signature": "signature" in expect, "out": out_path}
    env = dict(ctx["env"])
    for k, v in (ctx["subst"](case.get("env") or {})).items():
        if v is None:
            env.pop(k, None)
        else:
            env[k] = str(v)
    try:
        p = subprocess.run([sys.executable, "-c", PYFUNC_DRIVER], cwd=ctx["root"], env=env,
                           input=json.dumps(spec, ensure_ascii=False).encode("utf-8"), capture_output=True,
                           timeout=case.get("timeoutSec", PYFUNC_TIMEOUT))
    except subprocess.TimeoutExpired:
        _fail(f"pyfunc timeout: {module}.{func}")
    try:
        with open(out_path, encoding="utf-8") as f:
            res = json.load(f)
    except (OSError, ValueError):
        err = p.stderr.decode("utf-8", "replace").strip()[-300:]
        _fail(f"pyfunc driver produced no result (exit {p.returncode}): {err}")
    if "setup" in res:
        _fail(f"pyfunc {module}.{func}: {res['setup']}")
    if "signature" in expect:
        want = expect["signature"]
        if res.get("signature") != want:
            return (False, f"signature {res.get('signature')!r} != {want!r}")
        return (True, "")
    if "raises" in expect:
        if "raised" not in res:
            return (False, f"returned {res.get('returns')!r}, expected {expect['raises']}")
        if expect["raises"] not in res.get("mro", []):
            return (False, f"raised {res['raised']}: {res.get('message')}, expected {expect['raises']}")
        return (True, "")
    if "raised" in res:
        _skip_check(case, f"raised {res['raised']}: {res.get('message')}")
        # an unexpected exception is an execution error, so it never trips a sentinel or satisfies an xfail
        _fail(f"raised {res['raised']}: {res.get('message')} ({res.get('where', '?')})")
    if "returnsExact" in expect:
        want, got = ctx["subst"](expect["returnsExact"]), res.get("returns")
        if not json_equal(want, got):
            return (False, f"returnsExact: {json.dumps(got, ensure_ascii=False)[:300]} != "
                           f"{json.dumps(want, ensure_ascii=False)[:300]}")
        return (True, "")
    if "returns" in expect:
        errs = partial_match(ctx["subst"](expect["returns"]), res.get("returns"))
        if errs:
            return (False, "; ".join(errs[:5]))
    return (True, "")


# ---------------------------------------------------------------- fault (plugin copy)

STUB_IMPORT_ERROR = 'raise ImportError("hooktest substitute: {name} import_error")\n'
STUB_FUNC_RAISES = ('\n\ndef {func}(*args, **kwargs):  # hooktest substitute\n'
                    '    raise RuntimeError("hooktest substitute: {func} raises")\n')


class PluginCopy:
    """A plugin copy under <CASE>/plugin with substitutes and caps applied; maps script paths into the copy."""

    def __init__(self, case, ctx):
        src = case.get("pluginSrc")
        self.src = os.path.realpath(_resolve(ctx, src, REPO) if src else str(PLUGIN_SRC))
        if not os.path.isdir(self.src):
            _fail(f"plugin source not found: {src or PLUGIN_SRC}")
        self.dst = os.path.join(ctx["case_dir"], "plugin")
        if os.path.exists(self.dst):
            shutil.rmtree(self.dst)
        shutil.copytree(self.src, self.dst, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        hooks = os.path.join(self.dst, "hooks")
        subs = case.get("substitute") or {}
        if not isinstance(subs, dict):
            _fail("substitute must be {\"<file>.py\": \"import_error\" | \"func_raises:<func>\"}")
        for name, how in subs.items():
            if not re.fullmatch(r"[A-Za-z0-9_]+\.py", str(name)):
                _fail(f"substitute file must be a hooks/*.py name: {name!r}")
            path = os.path.join(hooks, name)
            if how == "import_error":
                with open(path, "w", encoding="utf-8", newline="") as f:
                    f.write(STUB_IMPORT_ERROR.format(name=name))
            elif isinstance(how, str) and re.fullmatch(r"func_raises:[A-Za-z_][A-Za-z0-9_]*", how):
                if not os.path.isfile(path):
                    _fail(f"substitute func_raises needs an existing {name}")
                with open(path, "a", encoding="utf-8", newline="") as f:
                    f.write(STUB_FUNC_RAISES.format(func=how.split(":", 1)[1]))
            else:
                _fail(f"substitute {name}: must be import_error | func_raises:<func>, got {how!r}")
        caps = case.get("caps")
        if caps is not None:
            if not isinstance(caps, dict):
                _fail("caps must be {NAME: json}")
            path = os.path.join(hooks, "rg_caps.py")
            if not os.path.isfile(path):
                _fail("caps needs hooks/rg_caps.py in the plugin copy")
            lines = []
            for k, v in caps.items():
                if not re.fullmatch(r"[A-Z][A-Z0-9_]*", str(k)):
                    _fail(f"caps name must be an UPPER_CASE constant: {k!r}")
                lines.append(f"{k} = {v!r}\n")
            with open(path, "a", encoding="utf-8", newline="") as f:
                f.write("\n# hooktest caps pin\n" + "".join(lines))

    def map_spec(self, spec, ctx):
        """Hook spec with its script moved into the copy and CLAUDE_PLUGIN_ROOT pointing at the copy."""
        spec = copy.deepcopy(spec)
        script = spec.get("script")
        if isinstance(script, str) and script:
            p = os.path.realpath(_resolve(ctx, script, REPO))
            rel = os.path.relpath(p, self.src) if os.path.splitdrive(p)[0].lower() == \
                os.path.splitdrive(self.src)[0].lower() else ".."
            if rel != ".." and not rel.startswith(".." + os.sep):
                spec["script"] = os.path.join(self.dst, rel)
        env = dict(spec.get("env") or {})
        env["CLAUDE_PLUGIN_ROOT"] = self.dst
        spec["env"] = env
        return spec


def _wants_copy(spec):
    return any(k in spec for k in ("substitute", "caps", "pluginSrc"))


HOOK_SPEC_KEYS = ("script", "args", "env", "stdin", "timeoutSec")


def _hook_spec(d):
    return {k: d[k] for k in HOOK_SPEC_KEYS if k in d}


def kind_fault(case, ctx):
    if "substitute" not in case and "caps" not in case:
        _fail("fault needs substitute and/or caps")
    has_steps = "steps" in case
    if has_steps == ("script" in case):
        _fail("fault takes either hook fields (script, ...) or steps[]")
    pc = PluginCopy(case, ctx)
    final = case.get("expect") or {}
    if not has_steps:
        spec = pc.map_spec(_hook_spec(case), ctx)
        before = ctx["before"](final)
        res = ctx["run_hook"](spec)
        errs = ctx["check_hook_expect"](final, res, before)
        return (not errs, "; ".join(errs))
    steps = case["steps"]
    if not isinstance(steps, list) or not steps:
        _fail("fault steps needs a non-empty list")
    first = ctx["before"](final)
    last, errs = None, []
    for i, st in enumerate(steps, 1):
        if not isinstance(st, dict):
            _fail(f"step {i} must be an object")
        if "mutate" in st:
            mut = st["mutate"] or {}
            unknown = set(mut) - {"state", "files"}
            if unknown:
                _fail(f"step {i} unknown mutate keys {sorted(unknown)}")
            plain = {}
            for rel, content in (mut.get("files") or {}).items():
                if isinstance(content, dict) and set(content) == {"append"}:
                    p = _resolve(ctx, rel, ctx["root"])
                    os.makedirs(os.path.dirname(p), exist_ok=True)
                    with open(p, "a", encoding="utf-8", newline="") as f:
                        f.write(ctx["subst"](content["append"]))
                else:
                    plain[rel] = content
            upd = {}
            if "state" in mut:
                upd["state"] = mut["state"]
            if plain:
                upd["files"] = plain
            if upd:
                ctx["apply_setup"](upd)
            continue
        sexp = st.get("expect") or {}
        before = ctx["before"](sexp)
        last = ctx["run_hook"](pc.map_spec(_hook_spec(st), ctx))
        errs += [f"step {i}: {e}" for e in ctx["check_hook_expect"](sexp, last, before)]
    if final:
        if last is None:
            _fail("fault steps has a final expect but no hook step")
        errs += [f"final: {e}" for e in ctx["check_hook_expect"](final, last, first)]
    return (not errs, "; ".join(errs))


# ---------------------------------------------------------------- concurrent

CONCURRENT_EXPECT = {"linesTotal", "perSessionLines", "allJson", "seqUnique", "seqMonotonicInEvents", "exitAll"}


def _fill(obj, values):
    if isinstance(obj, str):
        for k, v in values.items():
            obj = obj.replace("{" + k + "}", str(v))
        return obj
    if isinstance(obj, list):
        return [_fill(x, values) for x in obj]
    if isinstance(obj, dict):
        return {_fill(k, values): _fill(v, values) for k, v in obj.items()}
    return obj


def _act_files(act):
    """[(session dir name, path, is_events)] for runs/*/events*.jsonl, runs/*/spill-*.jsonl, _spill/*.jsonl."""
    out = []
    sessions = os.path.join(act, "sessions")
    if not os.path.isdir(sessions):
        return out
    for sk in sorted(os.listdir(sessions)):
        sdir = os.path.join(sessions, sk)
        runs = os.path.join(sdir, "runs")
        if os.path.isdir(runs):
            for rid in sorted(os.listdir(runs)):
                rdir = os.path.join(runs, rid)
                if not os.path.isdir(rdir):
                    continue
                for fn in sorted(os.listdir(rdir)):
                    if re.fullmatch(r"events.*\.jsonl", fn):
                        out.append((sk, os.path.join(rdir, fn), True))
                    elif re.fullmatch(r"spill-.*\.jsonl", fn):
                        out.append((sk, os.path.join(rdir, fn), False))
        spill = os.path.join(sdir, "_spill")
        if os.path.isdir(spill):
            for fn in sorted(os.listdir(spill)):
                if fn.endswith(".jsonl"):
                    out.append((sk, os.path.join(spill, fn), False))
    return out


def _concurrent_once(case, ctx):
    """Return (ok, msg, timed_out)."""
    procs, iters = case.get("procs"), case.get("iterations")
    if type(procs) is not int or procs < 1 or type(iters) is not int or iters < 1:
        _fail("concurrent needs integer procs >= 1 and iterations >= 1")
    step, argv = case.get("step"), case.get("argv")
    if (step is None) == (argv is None):
        _fail("concurrent takes either step (hook spec) or argv")
    sessions = case.get("sessions") or [ctx.get("session") or "s1"]
    if not isinstance(sessions, list) or not sessions:
        _fail("concurrent sessions must be a non-empty list")
    proc_timeout = case.get("procTimeoutSec", PROC_TIMEOUT)
    case_timeout = case.get("timeoutSec", CASE_TIMEOUT)
    expect = case.get("expect") or {}
    bad = _check_unknown(expect, CONCURRENT_EXPECT)
    if bad:
        return (False, bad, False)
    t0 = time.monotonic()
    deadline = t0 + case_timeout
    results, lock = [], threading.Lock()
    flags = {"timeout": False, "error": None}

    def worker(p):
        sid = sessions[p % len(sessions)]
        for i in range(iters):
            if time.monotonic() > deadline:
                flags["timeout"] = True
                return
            values = {"p": p, "i": i, "sid": sid, "sk": session_key(sid)}
            try:
                if step is not None:
                    spec = _fill(copy.deepcopy(step), values)
                    spec["timeoutSec"] = proc_timeout
                    if isinstance(spec.get("stdin"), dict):
                        spec["stdin"].setdefault("session_id", sid)
                    r = ctx["run_hook"](spec)
                    code = r["exit"]
                else:
                    env = dict(ctx["env"])
                    for k, v in ctx["subst"](_fill(case.get("env") or {}, values)).items():
                        if v is None:
                            env.pop(k, None)
                        else:
                            env[k] = str(v)
                    env.update({"HOOKTEST_P": str(p), "HOOKTEST_I": str(i), "HOOKTEST_SID": str(sid),
                                "HOOKTEST_SK": values["sk"]})
                    cmd = _py(ctx["subst"](_fill(argv, values)))
                    stdin = case.get("stdin")
                    data = b""
                    if isinstance(stdin, str):
                        data = ctx["subst"](_fill(stdin, values)).encode("utf-8")
                    elif stdin is not None:
                        data = json.dumps(ctx["subst"](_fill(stdin, values))).encode("utf-8")
                    code = subprocess.run(cmd, cwd=ctx["root"], env=env, input=data, capture_output=True,
                                          timeout=proc_timeout).returncode
            except subprocess.TimeoutExpired:
                flags["timeout"] = True
                return
            except Exception as e:
                if str(e).startswith("timeout"):
                    flags["timeout"] = True
                else:
                    flags["error"] = flags["error"] or f"{type(e).__name__}: {e}"
                return
            with lock:
                results.append((p, i, code))

    threads = [threading.Thread(target=worker, args=(p,), daemon=True) for p in range(procs)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(max(1.0, deadline - time.monotonic() + proc_timeout + 5))
    elapsed = time.monotonic() - t0
    if any(t.is_alive() for t in threads):
        flags["timeout"] = True
    if flags["error"]:
        _fail(f"concurrent worker error: {flags['error']}")
    if flags["timeout"] or elapsed > case_timeout:
        return (False, f"timeout after {elapsed:.1f}s (timeoutSec {case_timeout})", True)

    total, spill, per_sk, nonjson = 0, 0, {}, []
    seqs, mono = {}, []
    for sk, path, is_events in _act_files(ctx["act"]):
        last = None
        with open(path, encoding="utf-8", errors="replace") as f:
            for n, line in enumerate(f, 1):
                if not line.strip():
                    continue
                total += 1
                per_sk[sk] = per_sk.get(sk, 0) + 1
                if not is_events:
                    spill += 1
                try:
                    obj = json.loads(line)
                except ValueError:
                    nonjson.append(f"{os.path.basename(path)}:{n}")
                    continue
                seq = obj.get("seq") if isinstance(obj, dict) else None
                if seq is None:
                    continue
                seqs.setdefault(sk, []).append(seq)
                if is_events:
                    if last is not None and not (isinstance(seq, (int, float)) and seq > last):
                        mono.append(f"{os.path.basename(path)}:{n} seq {seq} after {last}")
                    last = seq if isinstance(seq, (int, float)) else last
    print(f"      [concurrent] lines={total} spillCount={spill} runs={len(results)}/{procs * iters} "
          f"elapsed={elapsed:.1f}s")
    if elapsed > case_timeout / 3:
        print(f"      [concurrent] WARN elapsed {elapsed:.1f}s > timeoutSec/3 ({case_timeout / 3:.0f}s)")
    errs = []
    if len(results) != procs * iters:
        errs.append(f"ran {len(results)} of {procs * iters}")
    if "linesTotal" in expect and total != expect["linesTotal"]:
        errs.append(f"linesTotal {total} != {expect['linesTotal']}")
    for sid, want in (expect.get("perSessionLines") or {}).items():
        got = per_sk.get(session_key(sid), 0)
        if got != want:
            errs.append(f"perSessionLines[{sid}] {got} != {want}")
    if expect.get("allJson") is True and nonjson:
        errs.append(f"non-JSON lines: {nonjson[:5]}")
    if expect.get("seqUnique") is True:
        for sk, vals in seqs.items():
            dup = sorted({json.dumps(v) for v in vals if vals.count(v) > 1})
            if dup:
                errs.append(f"duplicate seq in session {sk}: {dup[:5]}")
    if expect.get("seqMonotonicInEvents") is True and mono:
        errs.append(f"seq not increasing: {mono[:5]}")
    if "exitAll" in expect:
        bad_exit = [(p, i, c) for p, i, c in results if c != expect["exitAll"]]
        if bad_exit:
            errs.append(f"exit != {expect['exitAll']} for (p, i, code) {sorted(bad_exit)[:5]}")
    return (not errs, "; ".join(errs), False)


def kind_concurrent(case, ctx):
    ok, msg, timed_out = _concurrent_once(case, ctx)
    if not timed_out:
        return (ok, msg)
    print(f"      [concurrent] WARN {msg}; rerunning once in a fresh case directory")
    with ctx["new_case"](str(case.get("id", "concurrent")) + ".rerun", case.get("setup"), case.get("env")) as ctx2:
        ok, msg, timed_out = _concurrent_once(case, ctx2)
    if timed_out:
        _fail(f"timeout twice: {msg}")
    return (ok, msg)


# ---------------------------------------------------------------- bench

BENCH_EXPECT = {"medianMaxOverBaselineMs", "calibFactor", "p95WarnOverBaselineMs", "exit"}


def _calibrate_argv():
    mods = list(STDLIB_ALLOWED) + (["msvcrt"] if os.name == "nt" else ["fcntl"])
    return ["python", "-c", "import " + ", ".join(mods)]


def _time_ms(fn):
    t = time.perf_counter()
    fn()
    return (time.perf_counter() - t) * 1000.0


def _p95(vals):
    s = sorted(vals)
    return s[max(0, math.ceil(0.95 * len(s)) - 1)]


def kind_bench(case, ctx):
    target = case.get("target")
    if not isinstance(target, dict) or not target.get("script"):
        _fail("bench needs target (hook spec with script)")
    expect = case.get("expect") or {}
    bad = _check_unknown(expect, BENCH_EXPECT)
    if bad:
        return (False, bad)
    if not isinstance(expect.get("medianMaxOverBaselineMs"), (int, float)):
        _fail("bench needs expect.medianMaxOverBaselineMs")
    factor = expect.get("calibFactor", 0)
    reps, warmup = case.get("reps", BENCH_REPS), case.get("warmup", BENCH_WARMUP)
    if type(reps) is not int or reps < 1 or type(warmup) is not int or warmup < 0:
        _fail("bench reps must be >= 1 and warmup >= 0")
    spec = _hook_spec(target)
    if _wants_copy(target):
        spec = PluginCopy(target, ctx).map_spec(spec, ctx)
    env = dict(ctx["env"])
    want_exit = expect.get("exit", 0)
    codes = []

    def argv_runner(argv):
        cmd = _py(ctx["subst"](argv))
        return lambda: subprocess.run(cmd, cwd=ctx["root"], env=env, capture_output=True, timeout=PROC_TIMEOUT)

    def run_target():
        codes.append(ctx["run_hook"](spec)["exit"])

    def measure(fn):
        for _ in range(warmup):
            fn()
        return [_time_ms(fn) for _ in range(reps)]

    base = statistics.median(measure(argv_runner(case.get("baseline") or ["python", "-c", "pass"])))
    calib = statistics.median(measure(argv_runner(case.get("calibrate") or _calibrate_argv())))
    times = measure(run_target)
    med, p95 = statistics.median(times), _p95(times)
    limit = max(float(expect["medianMaxOverBaselineMs"]), float(factor) * (calib - base))
    print(f"      [bench] B={base:.1f}ms C={calib:.1f}ms median={med:.1f}ms p95={p95:.1f}ms limit={limit:.1f}ms")
    warn = expect.get("p95WarnOverBaselineMs")
    if isinstance(warn, (int, float)) and p95 - base > warn:
        print(f"      [bench] WARN p95-B {p95 - base:.1f}ms > {warn}ms")
    errs = []
    bad_codes = sorted({c for c in codes if c != want_exit})
    if bad_codes:
        errs.append(f"target exit {bad_codes} != {want_exit}")
    if med - base > limit:
        errs.append(f"median-B {med - base:.1f}ms > limit {limit:.1f}ms (B={base:.1f}ms C={calib:.1f}ms)")
    return (not errs, "; ".join(errs))


KINDS = {"schema": kind_schema, "pyfunc": kind_pyfunc, "fault": kind_fault, "concurrent": kind_concurrent,
         "bench": kind_bench}


# ---------------------------------------------------------------- self-test (--self-test --kinds ext)

_SCHEMA = {"type": "object", "required": ["a"], "additionalProperties": False,
           "properties": {"a": {"type": "integer", "minimum": 1}, "b": {"enum": ["x", "y"]}}}
_FX_MOD = {"fxmod.py": "import os\nN = {'n': 0}\nCONST = 1\n\ndef target():\n    return 'orig'\n\n"
                       "def go():\n    k = 0\n    while True:\n        k += 1\n        try:\n"
                       "            return {'value': target(), 'attempts': k}\n        except PermissionError:\n"
                       "            if k > 5:\n                raise\n\ndef echo(x):\n    return x\n\n"
                       "def const():\n    return CONST\n"}
_FX_PLUGIN = {
    "plug/hooks/rg_caps.py": "X = True\n\ndef as_dict():\n    return {'X': X}\n",
    "plug/hooks/fxdep.py": "def f():\n    return 'real'\n",
    "plug/hooks/entry.py": ("import json, os, sys\nsys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))\n"
                            "import rg_caps\nr = {'X': rg_caps.X, 'root': os.path.basename(os.environ.get('CLAUDE_PLUGIN_ROOT', ''))}\n"
                            "try:\n    import fxdep\n    r['dep'] = fxdep.f()\nexcept ImportError:\n"
                            "    r['dep'] = 'importerror'\nexcept RuntimeError:\n    r['dep'] = 'raised'\n"
                            "print(json.dumps(r))\n"),
}
_WORKER = ("import json, os, sys; d = os.path.join(os.environ['CLAUDE_PROJECT_DIR'], '.act', 'sessions', sys.argv[1], "
           "'runs', 'r1'); os.makedirs(d, exist_ok=True); p, i = int(sys.argv[2]), int(sys.argv[3]); "
           "open(os.path.join(d, 'events-%d-%d.jsonl' % (p, i)), 'w').write(json.dumps({'seq': p * 1000 + i}) + '\\n')")
_BENCH_FX = {"fx_pass.py": "pass\n", "fx_slow.py": "import time\ntime.sleep(0.3)\n"}

SELF_TEST = [
    {"id": "self.schema.valid", "kind": "schema", "schema": _SCHEMA, "instance": {"a": 2, "b": "x"},
     "expect": {"valid": True}},
    {"id": "self.schema.file", "kind": "schema", "setup": {"files": {"s.json": {"json": _SCHEMA},
                                                                       "i.json": {"json": {"a": 0}}}},
     "schema": "<ROOT>/s.json", "instance": "<ROOT>/i.json", "expect": {"valid": False}},
    {"id": "self.schema.mustfail", "kind": "schema", "schema": _SCHEMA, "instance": {"a": 2, "c": 1},
     "expect": {"valid": True}, "selfExpect": "FAIL"},
    {"id": "self.schema.unsupported", "kind": "schema", "schema": {"oneOf": [{"type": "string"}]}, "instance": "x",
     "expect": {"valid": True}, "selfExpect": "FAIL:schema error"},
    {"id": "self.pyfunc.returns", "kind": "pyfunc", "module": "json", "func": "loads", "args": ["{\"a\": [1, 2]}"],
     "expect": {"returns": {"a": [1, 2]}}},
    {"id": "self.pyfunc.patch", "kind": "pyfunc", "setup": {"files": _FX_MOD}, "module": "fxmod", "func": "go",
     "patch": {"fxmod.target": "raise:PermissionError:2"}, "expect": {"returns": {"value": "orig", "attempts": 3}}},
    {"id": "self.pyfunc.mustfail", "kind": "pyfunc", "module": "json", "func": "loads", "args": ["[1]"],
     "expect": {"returns": [2]}, "selfExpect": "FAIL"},
    {"id": "self.fault.caps", "kind": "fault", "setup": {"files": _FX_PLUGIN}, "pluginSrc": "<ROOT>/plug",
     "caps": {"X": False}, "script": "<ROOT>/plug/hooks/entry.py", "stdin": {},
     "expect": {"exit": 0, "stdoutJson": {"X": False, "root": "plugin", "dep": "real"}}},
    {"id": "self.fault.mustfail", "kind": "fault", "setup": {"files": _FX_PLUGIN}, "pluginSrc": "<ROOT>/plug",
     "caps": {"X": False}, "script": "<ROOT>/plug/hooks/entry.py", "stdin": {},
     "expect": {"exit": 0, "stdoutJson": {"X": True}}, "selfExpect": "FAIL"},
    {"id": "self.concurrent.ok", "kind": "concurrent", "procs": 2, "iterations": 3,
     "argv": ["python", "-c", _WORKER, "{sk}", "{p}", "{i}"],
     "expect": {"linesTotal": 6, "perSessionLines": {"s1": 6}, "allJson": True, "seqUnique": True, "exitAll": 0}},
    {"id": "self.concurrent.mustfail", "kind": "concurrent", "procs": 2, "iterations": 2,
     "argv": ["python", "-c", _WORKER, "{sk}", "{p}", "{i}"], "expect": {"linesTotal": 5}, "selfExpect": "FAIL"},
    {"id": "self.bench.ok", "kind": "bench", "setup": {"files": _BENCH_FX}, "reps": 3, "warmup": 1,
     "target": {"script": "<ROOT>/fx_pass.py", "stdin": {}},
     "expect": {"medianMaxOverBaselineMs": 5000, "calibFactor": 3}},
    {"id": "self.bench.mustfail", "kind": "bench", "setup": {"files": _BENCH_FX}, "reps": 3, "warmup": 0,
     "target": {"script": "<ROOT>/fx_slow.py", "stdin": {}},
     "expect": {"medianMaxOverBaselineMs": 50, "calibFactor": 0}, "selfExpect": "FAIL"},
]
