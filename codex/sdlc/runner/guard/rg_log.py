"""runguard hook-errors.log writer (design 2.4.2, 2.16).

Line format: "<iso-ts> <hook> <Kind>( <detail>)?" where Kind is an exception type name, ConfigWarning (detail
"<key path> cfg=<sha8>") or a notice code (NoSessionId, ClaimsLockTimeout, ClaimsReset,
ClaimsWriteFail). Hooks: record, gate, breaker and edit. Each line is at most 512 bytes and written with a single
O_APPEND os.write, without a lock. Over 1 MB the older half is dropped (tmp file + os.replace). A log path that is a
symbolic link (or not a regular file) is never written. The act directory itself is never created here.
No function raises. Imports no other rg_* module.
"""
import os, re, stat

LOG_NAME = "hook-errors.log"
LINE_RE = r"^\S+ (record|gate|breaker|edit) [A-Za-z][A-Za-z0-9]*( [A-Za-z0-9_.]+ cfg=[0-9a-f]{8})?$"
MAX_BYTES = 1048576
MAX_LINE = 512
TAIL_BYTES = 8192
HOOKS = ("record", "gate", "breaker", "edit")
NOTICE_CODES = ("NoSessionId", "ClaimsLockTimeout", "ClaimsReset", "ClaimsWriteFail")
COUNTED_WARNINGS = ("gate.ruleActions.G8",)   # ConfigWarning keys still counted as errors (D-20)

_LINE = re.compile(LINE_RE)
_TS = re.compile(r"^\S{1,64}$")
_KIND = re.compile(r"^[A-Za-z][A-Za-z0-9]{0,79}$")
_KEY = re.compile(r"^[A-Za-z0-9_.]{1,200}$")
_SHA = re.compile(r"^[0-9a-f]{8}$")
_O_BINARY = getattr(os, "O_BINARY", 0)
_O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)


def _is_link(st):
    """Symbolic link, or a Windows symlink/junction reparse point (cloud placeholders are not links)."""
    return stat.S_ISLNK(st.st_mode) or getattr(st, "st_reparse_tag", 0) in (0xA000000C, 0xA0000003)


def _log_path(act_path):
    if not isinstance(act_path, str) or not act_path:
        return None
    try:
        st = os.lstat(act_path)
    except OSError:
        return None
    if _is_link(st) or not stat.S_ISDIR(st.st_mode):
        return None
    return os.path.join(act_path, LOG_NAME)


def _writable_target(path):
    """(ok, size). ok False when the path is a link or not a regular file."""
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return (True, 0)
    except OSError:
        return (False, 0)
    if _is_link(st) or not stat.S_ISREG(st.st_mode):
        return (False, 0)
    return (True, st.st_size)


def _tail_lines(path, size):
    if size <= 0:
        return []
    try:
        with open(path, "rb") as f:
            if size > TAIL_BYTES:
                f.seek(size - TAIL_BYTES)
            data = f.read(TAIL_BYTES)
    except OSError:
        return []
    return data.decode("utf-8", "replace").splitlines()


def _trim(path, size):
    """Drop the older half once the log exceeds MAX_BYTES; the kept part starts at a line boundary."""
    if size <= MAX_BYTES:
        return True
    tmp = path + ".tmp"
    ok, _ = _writable_target(tmp)
    if not ok:
        return False
    try:
        with open(path, "rb") as f:
            f.seek(max(0, size - MAX_BYTES // 2))
            data = f.read(MAX_BYTES)
        cut = data.find(b"\n")
        data = data[cut + 1:] if cut >= 0 else b""
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | _O_BINARY | _O_NOFOLLOW, 0o644)
        try:
            os.write(fd, data)
        finally:
            os.close(fd)
        os.replace(tmp, path)
        return True
    except OSError:
        try:
            os.remove(tmp)
        except OSError:
            pass
        return False


def _append(path, line):
    """Write one line. Returns 1 on success, 0 otherwise."""
    data = (line + "\n").encode("utf-8", "replace")
    if len(data) > MAX_LINE or not _LINE.match(line):
        return 0
    ok, size = _writable_target(path)
    if not ok:
        return 0
    if size > MAX_BYTES:
        _trim(path, size)
        ok, _ = _writable_target(path)
        if not ok:
            return 0
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | _O_BINARY | _O_NOFOLLOW, 0o644)
    try:
        n = os.write(fd, data)
    finally:
        os.close(fd)
    return 1 if n == len(data) else 0


def _ts(now):
    return now if isinstance(now, str) and _TS.match(now) else "?"


def _hook(hook):
    return hook if hook in HOOKS else None


def error(act_path, hook, exc_name, now):
    """One "<ts> <hook> <ExceptionName>" line. No-op when act_path is None or the act directory is missing."""
    try:
        path, h = _log_path(act_path), _hook(hook)
        if path is None or h is None:
            return None
        kind = exc_name if isinstance(exc_name, str) and _KIND.match(exc_name) else "Exception"
        _append(path, "%s %s %s" % (_ts(now), h, kind))
    except Exception:
        pass
    return None


def config_warn(act_path, hook, keys, cfg_sha, now):
    """ConfigWarning lines, one per key. A key whose "<key> cfg=<sha>" line is already in the last 8 KB is skipped.
    Returns the number of lines written."""
    written = 0
    try:
        path, h = _log_path(act_path), _hook(hook)
        if path is None or h is None or not isinstance(keys, (list, tuple)):
            return 0
        sha = cfg_sha if isinstance(cfg_sha, str) and _SHA.match(cfg_sha) else "00000000"
        ok, size = _writable_target(path)
        if not ok:
            return 0
        seen = set()
        for ln in _tail_lines(path, size):
            parts = ln.split(" ")
            if len(parts) == 5 and parts[2] == "ConfigWarning":
                seen.add(parts[3] + " " + parts[4])
        for k in keys:
            if not isinstance(k, str) or not _KEY.match(k):
                continue
            detail = "%s cfg=%s" % (k, sha)
            if detail in seen:
                continue
            seen.add(detail)
            written += _append(path, "%s %s ConfigWarning %s" % (_ts(now), h, detail))
    except Exception:
        pass
    return written


def notice(act_path, hook, code, now):
    """One "<ts> <hook> <code>" line unless the same "<hook> <code>" is in the last 8 KB. Returns lines written."""
    try:
        path, h = _log_path(act_path), _hook(hook)
        if path is None or h is None or code not in NOTICE_CODES:
            return 0
        ok, size = _writable_target(path)
        if not ok:
            return 0
        for ln in _tail_lines(path, size):
            parts = ln.split(" ")
            if len(parts) == 3 and parts[1] == h and parts[2] == code:
                return 0
        return _append(path, "%s %s %s" % (_ts(now), h, code))
    except Exception:
        return 0


def _counts(raw):
    """1 when a complete log line counts as a hook error. Notice lines and ConfigWarning lines are not errors,
    except a ConfigWarning whose key is in COUNTED_WARNINGS. A line not matching LINE_RE counts (conservative)."""
    line = raw.decode("utf-8", "replace")
    if not _LINE.match(line):
        return 1
    parts = line.split(" ")
    if parts[2] in NOTICE_CODES:
        return 0
    if parts[2] == "ConfigWarning":
        return 1 if len(parts) > 3 and parts[3] in COUNTED_WARNINGS else 0
    return 1


def errors_since(act_path, offset):
    """(number of error lines after byte offset, current log size). Only complete lines are judged (see _counts).
    An offset past the end (log trimmed) counts from 0."""
    try:
        path = _log_path(act_path)
        if path is None:
            return (0, 0)
        ok, size = _writable_target(path)
        if not ok or size == 0:
            return (0, 0)
        start = offset if isinstance(offset, int) and not isinstance(offset, bool) and 0 <= offset <= size else 0
        count = 0
        rest = b""
        with open(path, "rb") as f:
            f.seek(start)
            while True:
                chunk = f.read(65536)
                if not chunk:
                    break
                lines = (rest + chunk).split(b"\n")
                rest = lines.pop()
                for ln in lines:
                    count += _counts(ln)
        return (count, size)
    except Exception:
        return (0, 0)
