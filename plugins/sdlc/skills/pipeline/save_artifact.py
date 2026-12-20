#!/usr/bin/env python
"""sdlc:pipeline save_artifact: the session saves a workflow's report when the workflow could not (REQ-016).

A stage workflow returns a wf-result.v1 object (docs/prd-ecosystem/schemas/wf-result.v1.schema.json):
  {status, artifacts:[{path, kind}], signals, degraded, error, report, written, path, reason, rosterSource}
When the workflow's own write was refused (written:false), the Markdown body is still in `report`. This tool writes
it to <dir>/<name> from the main session and appends one entry to <dir>/state.json `history`:
  {"stage": <stage>, "savedBy": "session", "reason": <reason verbatim>}      (AC-016-1, AC-016-3)
`reason` is copied byte for byte; it records the cause, it does not fix it. When the result has no `reason`
(null or missing) the key is left out.

When the workflow already wrote the file (written:true and `path` exists) nothing is rewritten and the entry is
  {"stage": <stage>, "savedBy": "workflow"}
When `report` is absent because the result was too large (AC-018-4), the body is read from artifacts[] (kind "report"
first, then the first entry with a path) and copied. Only a relative path that stays inside --dir or the project (the
current folder) once links are resolved is read; an absolute path, a `..` escape or a link out is skipped with a note.

Reading the result file (AC-018-5)
  .jsonl  one JSON value per line, read line by line (blank lines skipped); the result is the last object that has
          `report`, `status` or `written`.
  other   read as one JSON document.
  A file whose content does not match its extension (a .json holding JSON Lines, or a pretty-printed .jsonl) is read
  with the other reader, so the .json/.jsonl mix-up still yields the result. A {"result": {...}} wrapper is unwrapped.

All text is UTF-8 (open(..., encoding=...) everywhere, AC-016-4); the report is written without newline translation
so its bytes round-trip. state.json is replaced atomically (temp file + os.replace).

Usage
  python save_artifact.py --dir .sdlc/<slug> --stage S --result FILE [--name REPORT.md]
Output: one line
  [sdlc:save] saved <path> savedBy=<session|workflow> format=<json|jsonl> records=<n> sha256=<hex of the saved file>
Exit code: 0 saved (or already saved), 1 no report body to save, 2 usage or input error (missing or unreadable file).
"""
import argparse, hashlib, json, os, sys, tempfile
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

TAG = "[sdlc:save]"
RESULT_KEYS = ("report", "status", "written")


class InputError(Exception):
    """Usage or input error: exit 2."""


def _parse_lines(text):
    """JSON Lines: one value per non-blank line. Raises ValueError naming the first bad line."""
    records = []
    for no, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        try:
            records.append(json.loads(line))
        except ValueError as e:
            raise ValueError(f"line {no}: {e}")
    return records


def read_records(path):
    """Read a session artifact. Returns (format, records): format "jsonl" (records = one per line) or "json"
    (records = [the whole document]). The extension picks the first reader; the other is the fallback."""
    try:
        with open(path, encoding="utf-8-sig") as f:
            text = f.read()
    except OSError as e:
        raise InputError(f"cannot read {path}: {e}")
    except UnicodeDecodeError as e:
        raise InputError(f"{path} is not UTF-8: {e}")
    if not text.strip():
        raise InputError(f"{path} is empty")

    def as_jsonl():
        return "jsonl", _parse_lines(text)

    def as_json():
        return "json", [json.loads(text)]

    order = (as_jsonl, as_json) if path.lower().endswith(".jsonl") else (as_json, as_jsonl)
    errors = []
    for reader in order:
        try:
            return reader()
        except ValueError as e:
            errors.append(str(e))
    raise InputError(f"{path} is neither JSON nor JSON Lines ({'; '.join(errors)})")


def _unwrap(obj):
    if isinstance(obj, dict) and not any(k in obj for k in RESULT_KEYS) and isinstance(obj.get("result"), dict):
        return obj["result"]
    return obj


def pick_result(records):
    """The last object that looks like a wf-result (has report, status or written)."""
    for rec in reversed(records):
        rec = _unwrap(rec)
        if isinstance(rec, dict) and any(k in rec for k in RESULT_KEYS):
            return rec
    return None


def _inside(path, roots):
    real = os.path.normcase(os.path.realpath(path))
    for r in roots:
        r = os.path.normcase(os.path.realpath(r))
        try:
            if os.path.commonpath([real, r]) == r:
                return True
        except ValueError:
            continue
    return False


def _safe_artifact(p, base_dir):
    """(path, None) for a readable artifact inside --dir or the project (the current folder), else (None, why).

    Only relative paths are accepted; the file, with every link resolved, must stay inside one of those two folders, so an
    absolute path, a `..` escape or a link pointing outside is refused (M1)."""
    if not p or os.path.isabs(p) or os.path.splitdrive(p)[0] or p.startswith(("/", "\\")):
        return None, "absolute path"
    roots = [os.getcwd(), base_dir]                   # tried in this order, as before: the current folder, then --dir
    why = "not found"
    for root in roots:
        cand = os.path.join(root, p)
        if not os.path.isfile(cand):
            continue
        if not _inside(cand, roots):
            why = "outside --dir and the project"
            continue
        return cand, None
    return None, why


def report_body(result, base_dir, notes=None):
    """The Markdown body: `report` when it is a string, otherwise the artifacts[] report file. None when absent.

    A refused artifacts[] entry is skipped and listed in `notes` (a list) as "<path>: <why>"."""
    body = result.get("report")
    if isinstance(body, str):
        return body
    arts = [a for a in (result.get("artifacts") or []) if isinstance(a, dict) and isinstance(a.get("path"), str)]
    arts.sort(key=lambda a: 0 if a.get("kind") == "report" else 1)
    for a in arts:
        src, why = _safe_artifact(a["path"], base_dir)
        if src is None:
            if why != "not found" and notes is not None:
                notes.append(f"{a['path']!r}: {why}")
            continue
        try:
            with open(src, encoding="utf-8", newline="") as f:
                return f.read()
        except (OSError, UnicodeDecodeError) as e:
            raise InputError(f"cannot read artifact {a['path']}: {e}")
    return None


def _sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _atomic_write(path, text):
    d = os.path.dirname(os.path.abspath(path))
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".save-", dir=d)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
            f.write(text)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def append_history(state_file, entry):
    """Append entry to state.json history (created when missing). Other keys are kept as they are."""
    state = {}
    if os.path.isfile(state_file):
        try:
            with open(state_file, encoding="utf-8-sig") as f:
                state = json.load(f)
        except (OSError, ValueError) as e:
            raise InputError(f"cannot read {state_file}: {e}")
        if not isinstance(state, dict):
            raise InputError(f"{state_file} is not a JSON object")
    hist = state.get("history")
    if hist is None:
        hist = state["history"] = []
    if not isinstance(hist, list):
        raise InputError(f"{state_file} history is not a list")
    hist.append(entry)
    _atomic_write(state_file, json.dumps(state, ensure_ascii=False, indent=2) + "\n")


def save(dir_, stage, result_path, name="REPORT.md"):
    """Save the report of result_path into dir_/name and record it. Returns (exit code, message line)."""
    fmt, records = read_records(result_path)
    result = pick_result(records)
    if result is None:
        raise InputError(f"{result_path}: no wf-result object (report/status/written) in {len(records)} record(s)")
    out = os.path.join(dir_, name)
    state_file = os.path.join(dir_, "state.json")
    wpath = result.get("path")
    done = _safe_artifact(wpath, dir_)[0] if result.get("written") is True and isinstance(wpath, str) else None
    if done is not None:
        append_history(state_file, {"stage": stage, "savedBy": "workflow"})
        return 0, (f"{TAG} saved {done} savedBy=workflow format={fmt} records={len(records)} "
                   f"sha256={_sha256(done)}")
    notes = []
    body = report_body(result, dir_, notes)
    skipped = "".join(f" skipped={n}" for n in notes)
    if body is None:
        return 1, f"{TAG} ERROR no-report {result_path}: neither `report` nor a readable artifacts[].path{skipped}"
    if notes:
        print(f"{TAG} note artifacts refused (absolute, .. or link outside --dir and the project):{skipped}", file=sys.stderr)
    _atomic_write(out, body)
    entry = {"stage": stage, "savedBy": "session"}
    if result.get("reason") is not None:
        entry["reason"] = result["reason"]
    append_history(state_file, entry)
    return 0, f"{TAG} saved {out} savedBy=session format={fmt} records={len(records)} sha256={_sha256(out)}"


def _is_state_name(name):
    """True for every spelling that opens state.json on a case-insensitive or Windows file system (STATE.json, 'state.json.', 'state.json ')."""
    return name.rstrip(" .").casefold() == "state.json"


def _same_file(a, b):
    """True when both paths exist and are the same file (catches any other alias of state.json, e.g. an 8.3 short name)."""
    try:
        return os.path.exists(a) and os.path.exists(b) and os.path.samefile(a, b)
    except OSError:
        return False


def main(argv=None):
    ap = argparse.ArgumentParser(description="save a workflow report from the session (REQ-016)")
    ap.add_argument("--dir", required=True, help=".sdlc/<slug>")
    ap.add_argument("--stage", required=True)
    ap.add_argument("--result", required=True, help="wf-result file (.json or .jsonl)")
    ap.add_argument("--name", default="REPORT.md")
    a = ap.parse_args(argv)
    if os.path.basename(a.name) != a.name or a.name in ("", ".", "..") or _is_state_name(a.name) \
            or _same_file(os.path.join(a.dir, a.name), os.path.join(a.dir, "state.json")):
        print(f"{TAG} ERROR usage --name must be a plain file name other than state.json: {a.name!r}",
              file=sys.stderr)
        return 2
    try:
        code, line = save(a.dir, a.stage, a.result, a.name)
    except InputError as e:
        print(f"{TAG} ERROR input {e}", file=sys.stderr)
        return 2
    except OSError as e:
        print(f"{TAG} ERROR write {e}", file=sys.stderr)
        return 2
    print(line, file=sys.stderr if code else sys.stdout)
    return code


if __name__ == "__main__":
    sys.exit(main())
