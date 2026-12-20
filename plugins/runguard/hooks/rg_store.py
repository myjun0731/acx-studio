"""runguard store port: per-session OS lock, commit (state replace -> events append), spill, rotation and retention.

Contract: design 2.16 (rg_store), files 2.4.2, run lifecycle and retention 2.4.3, ADR-002, ADR-011.
- Imports: rg_runs, rg_log only (never the gate). msvcrt/fcntl only inside the os.name branch.
- Lock: byte 0 of the persistent file sessions/<sk>/.lock, non-blocking attempts with 5 ms -> x2 -> 20 ms backoff
  (each sleep jittered to 50-150 %, so waiters do not poll in step) up to store.lockTimeoutMs. os.lseek(fd, 0, 0)
  before every lock and unlock (msvcrt locks from the file position). A lock taken on a .lock file that session
  retention has just removed is dropped and taken again once.
- Fair wait (commit and read_state): a waiter that does not get the lock at once takes a ticket in
  sessions/<sk>/.lock.q/ (file name = system-wide monotonic ns, pid, random; the owner holds a byte lock on it) and
  tries the session lock only when no live ticket older than its own is ahead, so waiters get the lock in arrival
  order and a process that commits in a tight loop cannot starve the others into LockTimeout. A newcomer goes
  straight to the lock only while the queue is empty. A ticket whose owner is gone (lockable and older than
  QUEUE_STALE_SEC) is deleted; a ticket older than the waiter's own timeout is not waited for. Tickets are removed
  once the lock is held or the wait ends. A ticket left by an owner killed while waiting is deleted by the next
  waiter, the empty-queue check or retention (_live_queue). Session retention never removes a session with live
  tickets. A .lock.q that is a link or junction is no queue: it is never listed or followed (retention removes
  the link itself, not its target).
- read_state reads under the same session lock (READ_LOCK_TIMEOUT_MS, then unlocked): on Windows a reader holding
  state.json open makes the writer's os.replace fail.
- Inside the session lock: read state -> migrate -> ensure_run -> seq = lastSeq + 1 -> mutate -> meta.writer ->
  state.json.tmp + os.replace -> one os.write append of the event line (plus the derived lines that mutate queued in
  `extra`, act-prd-phase2b D-2b-12). A failed replace keeps the previous state and spills the
  event with seq null; a failed append spills it with the assigned seq; a lock timeout spills to sessions/<sk>/_spill/.
  In every spill case the state change of that commit is not applied (spill keeps the event line only).
- Crash recovery: before the state replace each commit overwrites sessions/<sk>/pending.json with its runId and
  lines. A commit that finds the previous run's events ending below meta.lastSeq (a process ended between the state
  replace and the append; a run without any events file counts as no lines) writes one SeqGap line to
  hook-errors.log and appends the missing lines from pending.json (seq above the last event line, at most
  meta.lastSeq) before its own, so the events file has every seq again.
- Session retention deletes another session's directory only while holding that session's lock (non-blocking) and
  only when its run.updatedAt read under that lock is still the one the plan was made from.
- Never creates the act directory or its marker. Paths that are symbolic links are never written (SymlinkRefused).
- Unexpected errors outside these branches propagate to the caller (the entry point is fail-open).
- update_doc (act-prd-phase2c D-2c-11): documents beside the sessions (DOC_NAMES) under their own <name>.lock,
  read -> pure mutate -> the same atomic replace; it never raises and reports a notice code instead.
"""
import json, os, re, stat, time, datetime, errno

import rg_runs, rg_log, rg_events

LOCK_NAME = ".lock"
STATE_NAME = "state.json"
EVENTS_NAME = "events.jsonl"
ROTATED_NAME = "events.1.jsonl"
SPILL_DIR = "_spill"
SPILL_MAX_BYTES = 1048576
LINE_MAX_BYTES = 4096
EXTRA_MAX_LINES = 4      # derived event lines per commit (D-2b-12); the rest is dropped with one EmitOverflow line
REPLACE_RETRIES = 6
REPLACE_RETRY_SEC = 0.05
BACKOFF_START_SEC = 0.005
BACKOFF_MAX_SEC = 0.02
READ_LOCK_TIMEOUT_MS = 1000
QUEUE_SUFFIX = ".q"          # fair-wait ticket directory beside the lock file (<lock>.q)
QUEUE_POLL_SEC = 0.002       # how often a waiter re-reads the queue / the head re-tries the lock
QUEUE_STALE_SEC = 0.5        # a lockable ticket at least this old has lost its owner
PENDING_NAME = "pending.json"

# Same values as rg_core.DEFAULTS (design 2.5); used only when cfg lacks a key. rg_core is not imported here.
_FALLBACK = {
    ("record", "eventsMaxBytes"): 5242880,
    ("record", "keepRuns"): 20,
    ("record", "keepSessions"): 20,
    ("record", "maxUnits"): 200,
    ("store", "lockTimeoutMs"): 3000,
}
_HOOK_BY_EVENT = {"PostToolUse": "record", "PostToolUseFailure": "record", "SessionStart": "record",
                  "Stop": "breaker", "SubagentStop": "breaker", "UserPromptSubmit": "breaker", "Breaker": "breaker",
                  "StopFailure": "record"}
_SK_RE = re.compile(r"^[0-9a-f]{16}$")
_RUN_RE = re.compile(r"^[0-9a-f]{12}$")
_O_BINARY = getattr(os, "O_BINARY", 0)
_O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
_BUSY_ERRNO = tuple(getattr(errno, n) for n in ("EAGAIN", "EWOULDBLOCK", "EACCES", "EDEADLK", "EDEADLOCK")
                    if hasattr(errno, n))  # contention, not a lock error

if os.name == "nt":
    import msvcrt

    def _try_lock(fd):
        os.lseek(fd, 0, 0)
        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)

    def _unlock(fd):
        os.lseek(fd, 0, 0)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
else:
    import fcntl

    def _try_lock(fd):
        os.lseek(fd, 0, 0)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def _unlock(fd):
        os.lseek(fd, 0, 0)
        fcntl.flock(fd, fcntl.LOCK_UN)


class LockTimeout(Exception):
    """The session lock was not acquired within store.lockTimeoutMs."""


CommitResult = dict  # {"runId": str|None, "seq": int|None, "spilled": bool,
#                       "reason": None|"LockTimeout"|"ReplaceFailed"|"AppendFailed"|"UnknownVersion",
#                       "migratedFrom": int|None}  previous schemaVersion when this commit migrated the state


# ---------------------------------------------------------------- small helpers

def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _cfg_int(cfg, section, key):
    sec = cfg.get(section) if isinstance(cfg, dict) else None
    v = sec.get(key) if isinstance(sec, dict) else None
    return v if _is_int(v) else _FALLBACK[(section, key)]


def _is_link(st):
    """Symbolic link, or a Windows symlink/junction reparse point."""
    return stat.S_ISLNK(st.st_mode) or getattr(st, "st_reparse_tag", 0) in (0xA000000C, 0xA0000003)


def _lstat(path):
    try:
        return os.lstat(path)
    except FileNotFoundError:
        return None


def _refuse_link(path):
    """True when path exists and is a symbolic link or not a regular file (never written)."""
    st = _lstat(path)
    return st is not None and (_is_link(st) or not stat.S_ISREG(st.st_mode))


def _real_dir(path):
    st = _lstat(path)
    return st is not None and not _is_link(st) and stat.S_ISDIR(st.st_mode)


def _mkdir(path):
    """Create one directory level; an existing real directory is fine, a link or file is refused."""
    try:
        os.mkdir(path)
    except FileExistsError:
        pass
    if not _real_dir(path):
        raise NotADirectoryError(path)


def _hook(ctx):
    h = ctx.get("hook") if isinstance(ctx, dict) else None
    if h in rg_log.HOOKS:
        return h
    return _HOOK_BY_EVENT.get(ctx.get("event") if isinstance(ctx, dict) else None, "record")


def _epoch(ts):
    if not isinstance(ts, str) or not ts:
        return None
    t = ts.strip()
    if t.endswith(("Z", "z")):
        t = t[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(t)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    return dt.timestamp()


def _sort_key(epoch):
    """Fixed-width text so rg_runs.plan_run_retention can sort createdAt values as strings."""
    return "%020.6f" % max(0.0, epoch)


def _jitter(delay):
    """delay scaled to 50-150 % (os.urandom: the random module is not on the import allow list)."""
    return delay * (0.5 + os.urandom(1)[0] / 255.0)


def _read_json(path):
    with open(path, "rb") as f:
        return json.loads(f.read().decode("utf-8"))


def _rmtree(path):
    """Delete a directory tree without following links (shutil is not on the import allow list)."""
    with os.scandir(path) as it:
        entries = [e.name for e in it]
    for name in entries:
        full = os.path.join(path, name)
        st = _lstat(full)
        if st is None:
            continue
        if _is_link(st):
            # Symlink or Windows junction: remove the link itself, never descend into its target.
            try:
                os.unlink(full)
            except OSError:
                os.rmdir(full)  # a directory link / junction on Windows
        elif stat.S_ISDIR(st.st_mode):
            _rmtree(full)
        else:
            os.remove(full)
    os.rmdir(path)


# ---------------------------------------------------------------- public: paths and lock

def session_dir(act_path, session_id):
    """<act>/sessions/<sk>. The caller checks that session_id exists; a missing one raises ValueError."""
    sk = rg_runs.session_key(session_id)
    if sk is None:
        raise ValueError("no session id")
    return os.path.join(act_path, "sessions", sk)


def _ticket_ns(name):
    """Creation time (time.perf_counter_ns, system-wide) encoded at the start of a ticket name, or None."""
    head = name.split("-", 1)[0]
    return int(head) if head.isdigit() and name.endswith(".t") else None


def _ticket_alive(path, age_ns):
    """A young ticket counts as alive (its owner locks it right after creating it). An older one is alive while its
    owner holds its byte lock; otherwise it is deleted and reported as gone."""
    if age_ns < QUEUE_STALE_SEC * 1e9:
        return True
    try:
        fd = os.open(path, os.O_RDWR | _O_BINARY | _O_NOFOLLOW)
    except OSError:
        return False                     # already removed (or unreadable): not waited for
    got = False
    try:
        try:
            _try_lock(fd)
            got = True
        except OSError:
            return True
        _unlock(fd)
    finally:
        os.close(fd)
    if got:
        try:
            os.remove(path)
        except OSError:
            pass
    return False


class _Ticket(object):
    """A fair-wait ticket: <qdir>/<ns>-<pid>-<rand>.t held under its own byte lock until close()."""

    def __init__(self, qdir):
        self.name = "%020d-%d-%s.t" % (time.perf_counter_ns(), os.getpid(), os.urandom(4).hex())
        self.path = os.path.join(qdir, self.name)
        self.fd = os.open(self.path, os.O_RDWR | os.O_CREAT | os.O_EXCL | _O_BINARY | _O_NOFOLLOW, 0o644)
        try:
            _try_lock(self.fd)
        except OSError:
            pass                          # unlocked ticket: still honoured while young

    def close(self):
        if self.fd is None:
            return
        try:
            _unlock(self.fd)
        except OSError:
            pass
        try:
            os.close(self.fd)
        except OSError:
            pass
        self.fd = None
        for _ in range(3):                # Windows: a peer checking the ticket keeps it open for a moment
            try:
                os.remove(self.path)
                return
            except FileNotFoundError:
                return
            except OSError:
                time.sleep(0.001)


def _queue_names(qdir):
    """Ticket names in qdir, sorted. A qdir that is a link or junction (or not a directory) is no queue: it is never
    listed, so _live_queue never follows it to delete files outside the session directory."""
    if not _real_dir(qdir):
        return []
    try:
        with os.scandir(qdir) as it:
            return sorted(e.name for e in it if _ticket_ns(e.name) is not None)
    except OSError:
        return []


def _ticket_age(name, now):
    """Age in ns for the staleness check. A name far in the future (more than QUEUE_STALE_SEC ahead: written
    before a reboot reset the counter) counts by its distance, so it is checked like an old ticket."""
    age = now - _ticket_ns(name)
    return -age if age < -QUEUE_STALE_SEC * 1e9 else age


def _live_queue(qdir):
    """Ticket names after deleting the ones whose owner is gone (_ticket_alive), sorted. An owner killed while it
    waited (no close()) leaves its ticket behind; this sweep keeps such a ticket from blocking session retention
    and the empty-queue fast path forever."""
    names = _queue_names(qdir)
    if not names:
        return names
    now = time.perf_counter_ns()
    return [n for n in names if _ticket_alive(os.path.join(qdir, n), _ticket_age(n, now))]


class _Lock(object):
    """Context manager for the 2.4.2 byte lock. __enter__ returns True (held) or False (non-blocking miss)."""

    def __init__(self, lock_path, timeout_ms, blocking, fair=False):
        self.path = lock_path
        self.timeout = max(0, timeout_ms if _is_int(timeout_ms) else _FALLBACK[("store", "lockTimeoutMs")]) / 1000.0
        self.blocking = blocking
        self.fair = fair
        self.fd = None
        self.held = False

    def _attempt(self):
        try:
            _try_lock(self.fd)
            return True
        except OSError as e:
            if getattr(e, "errno", None) in _BUSY_ERRNO:
                return False
            raise

    def __enter__(self):
        if _refuse_link(self.path):
            raise OSError("lock path is not a regular file: " + self.path)
        self.fd = os.open(self.path, os.O_RDWR | os.O_CREAT | _O_BINARY | _O_NOFOLLOW, 0o644)
        try:
            deadline = time.monotonic() + self.timeout
            if self.blocking and self.fair:
                self.held = self._fair_wait(deadline)
            elif self._attempt():
                self.held = True
            elif self.blocking:
                self.held = self._spin(deadline)
        except BaseException:
            self._close()
            raise
        if not self.held:
            self._close()
        return self.held

    def _my_turn(self, qdir, mine):
        """No live ticket older than mine that is younger than my own timeout (those owners have given up). Older
        tickets are not waited for, but one whose owner is gone is still deleted on the way (_ticket_alive)."""
        now = time.perf_counter_ns()
        limit = self.timeout * 1e9
        for name in _queue_names(qdir):
            if name >= mine:
                return True
            age = now - _ticket_ns(name)
            if _ticket_alive(os.path.join(qdir, name), age) and age < limit:
                return False
        return True

    def _spin(self, deadline):
        """Unordered wait: attempts with jittered exponential backoff. True when held; raises LockTimeout."""
        delay = BACKOFF_START_SEC
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                raise LockTimeout(self.path)
            time.sleep(min(_jitter(delay), left))
            delay = min(delay * 2, BACKOFF_MAX_SEC)
            if self._attempt():
                return True

    def _fair_wait(self, deadline):
        """Arrival-order wait (module docstring). True when held; raises LockTimeout. Without a usable ticket
        directory (a link, or no room for a ticket) it falls back to the unordered wait."""
        qdir = self.path + QUEUE_SUFFIX
        try:
            _mkdir(qdir)
        except FileNotFoundError:
            raise                         # the session directory was removed: the caller locks again
        except OSError:
            return self._attempt() or self._spin(deadline)
        if not _live_queue(qdir) and self._attempt():
            return True
        try:
            ticket = _Ticket(qdir)
        except OSError:
            return self._attempt() or self._spin(deadline)
        try:
            while True:
                if self._my_turn(qdir, ticket.name) and self._attempt():
                    return True
                left = deadline - time.monotonic()
                if left <= 0:
                    raise LockTimeout(self.path)
                time.sleep(min(_jitter(QUEUE_POLL_SEC), left))
        finally:
            ticket.close()

    def _close(self):
        if self.fd is None:
            return
        try:
            if self.held:
                _unlock(self.fd)
        except OSError:
            pass
        finally:
            self.held = False
            try:
                os.close(self.fd)
            except OSError:
                pass
            self.fd = None

    def __exit__(self, exc_type, exc, tb):
        self._close()
        return False


def lock(lock_path, timeout_ms, blocking=True):
    """OS byte lock on lock_path (2.4.2). blocking=False: one attempt, the context value says whether it is held.
    blocking=True: retries with backoff and raises LockTimeout after timeout_ms."""
    return _Lock(lock_path, timeout_ms, blocking)


def _fair_lock(lock_path, timeout_ms):
    """Blocking lock() that waits in arrival order through the <lock_path>.q ticket directory (module docstring)."""
    return _Lock(lock_path, timeout_ms, True, fair=True)


# ---------------------------------------------------------------- public: read

def read_state(act_path, session_id):
    """The session's state.json; None when missing, unreadable or not a JSON object.

    The read holds the session lock (at most READ_LOCK_TIMEOUT_MS) so it never overlaps a commit's state replace:
    on Windows an open reader makes os.replace fail and that commit's state change would be lost. Without a lock file,
    or when the lock is not acquired in time, the file is read without the lock."""
    try:
        sdir = session_dir(act_path, session_id)
        path = os.path.join(sdir, STATE_NAME)
        if _refuse_link(path):
            return None
        data = _read_locked(sdir, path)
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _read_locked(sdir, path):
    lock_path = os.path.join(sdir, LOCK_NAME)
    if _lstat(path) is None or _lstat(lock_path) is None:
        return _read_json(path)
    try:
        with _fair_lock(lock_path, READ_LOCK_TIMEOUT_MS) as held:
            if held:
                return _read_json(path)
    except LockTimeout:
        pass
    return _read_json(path)


# ---------------------------------------------------------------- event lines and spill

def _event_line(event):
    """One JSON line (with newline) of at most LINE_MAX_BYTES; the summary is shortened to fit."""
    ev = dict(event)
    data = (json.dumps(ev, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8", "replace")
    if len(data) <= LINE_MAX_BYTES:
        return data
    summary = ev.get("summary") if isinstance(ev.get("summary"), str) else ""
    over = len(data) - LINE_MAX_BYTES
    while summary and over > 0:
        summary = summary[:max(0, len(summary) - max(1, over // 2))]
        ev["summary"] = summary
        data = (json.dumps(ev, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8", "replace")
        over = len(data) - LINE_MAX_BYTES
    if over > 0:
        for k, v in list(ev.items()):
            if isinstance(v, str) and len(v) > 64:
                ev[k] = v[:64]
        data = (json.dumps(ev, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8", "replace")
    return data[:LINE_MAX_BYTES - 1] + b"\n" if len(data) > LINE_MAX_BYTES else data


def _trim_spill_dir(spill_dir):
    """Keep sessions/<sk>/_spill under SPILL_MAX_BYTES by deleting the oldest files."""
    files = []
    for entry in os.scandir(spill_dir):
        if entry.is_file(follow_symlinks=False) and entry.name.endswith(".jsonl"):
            st = entry.stat(follow_symlinks=False)
            files.append((st.st_mtime, entry.name, st.st_size))
    total = sum(f[2] for f in files)
    files.sort()
    for _, name, size in files:
        if total <= SPILL_MAX_BYTES:
            break
        try:
            os.remove(os.path.join(spill_dir, name))
            total -= size
        except OSError:
            pass


def _spill(directory, event, seq, is_session_spill):
    """Write the event as one line of a new spill-<pid>-<ms>.jsonl in directory. Never raises."""
    try:
        _mkdir(directory)
        ev = dict(event)
        ev["seq"] = seq
        ev["spill"] = True
        name = "spill-%d-%d.jsonl" % (os.getpid(), int(time.time() * 1000))
        path = os.path.join(directory, name)
        if _refuse_link(path):
            return False
        with open(path, "ab") as f:
            f.write(_event_line(ev))
        if is_session_spill:
            _trim_spill_dir(directory)
        return True
    except Exception:
        return False


# ---------------------------------------------------------------- state replace, append, rotation

def _write_state(path, state):
    """state.json.tmp + os.replace with PermissionError retries. True on success; the tmp file never stays."""
    tmp = path + ".tmp"
    if _refuse_link(path) or _refuse_link(tmp):
        return False
    data = (json.dumps(state, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8", "replace")
    try:
        with open(tmp, "wb") as f:
            f.write(data)
        for attempt in range(REPLACE_RETRIES + 1):
            try:
                os.replace(tmp, path)
                return True
            except PermissionError:
                if attempt == REPLACE_RETRIES:
                    raise
                time.sleep(REPLACE_RETRY_SEC)
    except OSError:
        pass
    try:
        os.remove(tmp)
    except OSError:
        pass
    return False


def _rotate(run_dir, max_bytes):
    """Before an append: events.jsonl larger than max_bytes becomes events.1.jsonl (the old .1 is deleted)."""
    events = os.path.join(run_dir, EVENTS_NAME)
    st = _lstat(events)
    if st is None or not rg_runs.should_rotate(st.st_size, max_bytes):
        return
    rotated = os.path.join(run_dir, ROTATED_NAME)
    if _refuse_link(rotated):
        return
    if _lstat(rotated) is not None:
        os.remove(rotated)
    os.rename(events, rotated)


def _run_dir(sdir, run_id):
    """sessions/<sk>/runs/<runId>, created level by level (never through a link)."""
    runs = os.path.join(sdir, "runs")
    _mkdir(runs)
    run_dir = os.path.join(runs, run_id)
    _mkdir(run_dir)
    return run_dir


def _spill_in_run(sdir, run_id, event, seq):
    try:
        run_dir = _run_dir(sdir, run_id)
    except OSError:
        return _spill(os.path.join(sdir, SPILL_DIR), event, seq, True)
    return _spill(run_dir, event, seq, False)


def _append(sdir, run_id, events_in, max_bytes):
    """Rotate if needed, then one os.write of all lines (the event and its derived lines). Returns None on success
    or the failure kind."""
    try:
        run_dir = _run_dir(sdir, run_id)
        events = os.path.join(run_dir, EVENTS_NAME)
        if _refuse_link(events):
            return "SymlinkRefused"
        try:
            _rotate(run_dir, max_bytes)
        except OSError:
            pass  # rotation is best effort; the append still goes to events.jsonl
        data = b"".join(_event_line(e) for e in events_in)
        fd = os.open(events, os.O_WRONLY | os.O_APPEND | os.O_CREAT | _O_BINARY | _O_NOFOLLOW, 0o644)
        try:
            n = os.write(fd, data)
        finally:
            os.close(fd)
        return None if n == len(data) else "AppendFailed"
    except OSError:
        return "AppendFailed"


# ---------------------------------------------------------------- retention

def _run_created(run_dir):
    """createdAt of a run directory: ts of its first event (events.1.jsonl first when rotated), else mtime."""
    for name in (ROTATED_NAME, EVENTS_NAME):
        p = os.path.join(run_dir, name)
        try:
            if _refuse_link(p) or _lstat(p) is None:
                continue
            with open(p, "rb") as f:
                first = f.readline(LINE_MAX_BYTES + 1)
            ep = _epoch(json.loads(first.decode("utf-8")).get("ts"))
            if ep is not None:
                return ep
        except (OSError, ValueError, AttributeError):
            continue
    try:
        return os.lstat(run_dir).st_mtime
    except OSError:
        return 0.0


def _retain_runs(sdir, keep, current_id, now):
    runs_dir = os.path.join(sdir, "runs")
    if not _real_dir(runs_dir):
        return
    items = []
    for entry in os.scandir(runs_dir):
        if not _RUN_RE.match(entry.name) or not entry.is_dir(follow_symlinks=False):
            continue
        if entry.name == current_id:
            ep = _epoch(now)
            ep = ep if ep is not None else time.time()
        else:
            ep = _run_created(os.path.join(runs_dir, entry.name))
        items.append((entry.name, _sort_key(ep)))
    for name in rg_runs.plan_run_retention(items, keep):
        if name == current_id:
            continue
        try:
            _rmtree(os.path.join(runs_dir, name))
        except OSError:
            pass


def _retain_sessions(act_path, own_sk, keep, timeout_ms, now):
    """Global lock, one non-blocking attempt (lock order session -> global). Skipped when it is busy."""
    with lock(os.path.join(act_path, LOCK_NAME), timeout_ms, blocking=False) as got:
        if not got:
            return False
        base = os.path.join(act_path, "sessions")
        items = []
        for entry in os.scandir(base):
            if not _SK_RE.match(entry.name) or entry.name == own_sk or not entry.is_dir(follow_symlinks=False):
                continue
            try:
                p = os.path.join(base, entry.name, STATE_NAME)
                if _refuse_link(p):
                    continue
                st = _read_json(p)
                upd = st.get("run", {}).get("updatedAt") if isinstance(st, dict) else None
            except (OSError, ValueError, AttributeError):
                continue  # activity unknown: never deleted
            if isinstance(upd, str):
                items.append((entry.name, upd))
        seen = dict(items)
        for sk in rg_runs.plan_session_retention(items, keep, own_sk, now):
            if sk == own_sk or not _SK_RE.match(sk):
                continue
            try:
                _remove_session(os.path.join(base, sk), seen.get(sk))
            except OSError:
                pass
        return True


def _updated_at(sdir):
    p = os.path.join(sdir, STATE_NAME)
    if _refuse_link(p):
        return None
    try:
        st = _read_json(p)
        upd = st.get("run", {}).get("updatedAt") if isinstance(st, dict) else None
    except (OSError, ValueError, AttributeError):
        return None
    return upd if isinstance(upd, str) else None


def _remove_session(sdir, planned_upd):
    """Delete one idle session directory under its own session lock (one non-blocking attempt).

    Busy lock, or a run.updatedAt that changed since the retention plan was made: the directory stays. Everything
    but the .lock file is removed while the lock is held; the .lock file and the directory go last (POSIX: still under
    the lock; Windows: after closing it, since an open file cannot be deleted there). A commit that took the lock of
    the removed file notices it (_lock_current) and locks again."""
    lock_path = os.path.join(sdir, LOCK_NAME)
    if _lstat(lock_path) is None:
        if _updated_at(sdir) != planned_upd:
            return False
        _rmtree(sdir)
        return True
    with lock(lock_path, 0, blocking=False) as got:
        if not got or _updated_at(sdir) != planned_upd or _live_queue(lock_path + QUEUE_SUFFIX):
            return False                  # busy, resumed, or a commit is waiting in the fair queue
        with os.scandir(sdir) as it:
            names = [e.name for e in it if e.name != LOCK_NAME]
        for name in names:
            full = os.path.join(sdir, name)
            st = _lstat(full)
            if st is None:
                continue
            if not _is_link(st) and stat.S_ISDIR(st.st_mode):
                _rmtree(full)
            else:
                try:
                    os.unlink(full)
                except OSError:
                    os.rmdir(full)
        if os.name != "nt":
            os.remove(lock_path)
            os.rmdir(sdir)
            return True
    os.remove(lock_path)
    os.rmdir(sdir)
    return True


# ---------------------------------------------------------------- commit

def commit(act_path, cfg, ctx, event, mutate, now, extra=None):
    """Record one event for ctx["session_id"] (design 2.16). Returns a CommitResult.

    Session lock -> read state, migrate (schemaVersion > rg_runs.SCHEMA_VERSION: nothing written, reason
    UnknownVersion) -> ensure_run (new run: run retention; new session state: session retention attempt) ->
    seq = lastSeq + 1 -> state = mutate(state, seq) -> event["seq"] = seq -> meta.writer -> state replace ->
    events append (rotation) -> unlock.

    extra (D-2b-12): None, or a list the caller passes empty and mutate fills with (action, summary) pairs. Each pair
    becomes a copy of the event with only action and summary replaced, numbered seq + 1, seq + 2, ... after the
    event, in the same lock and the same append; meta.lastSeq is the last number used. At most EXTRA_MAX_LINES pairs
    are written; the rest are dropped with one EmitOverflow log line. Pairs that are not two strings (action may be
    None) are ignored. extra=None writes the same event bytes as before.
    """
    ctx = ctx if isinstance(ctx, dict) else {}
    if not _real_dir(act_path):
        raise FileNotFoundError("act directory missing: %s" % act_path)
    hook = _hook(ctx)
    sdir = session_dir(act_path, ctx.get("session_id"))
    ev = dict(event) if isinstance(event, dict) else {}
    ev.setdefault("v", rg_events.VERSION)
    ev.setdefault("ts", now)
    timeout_ms = _cfg_int(cfg, "store", "lockTimeoutMs")

    lock_path = os.path.join(sdir, LOCK_NAME)
    for attempt in (0, 1):
        _mkdir(os.path.join(act_path, "sessions"))
        _mkdir(sdir)
        held = _fair_lock(lock_path, timeout_ms)
        try:
            held.__enter__()
        except (LockTimeout, OSError) as e:
            if attempt == 0 and isinstance(e, FileNotFoundError):
                continue                    # the directory was removed by retention between mkdir and open
            # Timeout, or a lock error that is not contention: same spill path (ADR-002 (3)).
            _spill(os.path.join(sdir, SPILL_DIR), ev, None, True)
            rg_log.error(act_path, hook, "LockTimeout" if isinstance(e, LockTimeout) else type(e).__name__, now)
            return {"runId": None, "seq": None, "spilled": True, "reason": "LockTimeout", "migratedFrom": None}
        if attempt == 1 or _lock_current(held.fd, lock_path):
            break
        held.__exit__(None, None, None)     # the lock file was removed by session retention: lock again
    try:
        return _commit_locked(act_path, cfg, ctx, ev, mutate, now, sdir, hook, timeout_ms, extra)
    finally:
        held.__exit__(None, None, None)


def _lock_current(fd, lock_path):
    """The locked descriptor is still the file at lock_path (session retention did not remove it meanwhile)."""
    try:
        a, b = os.fstat(fd), _lstat(lock_path)
    except OSError:
        return False
    return b is not None and (a.st_dev, a.st_ino) == (b.st_dev, b.st_ino)


NO_EVENTS = -1   # _last_event_seq: the run has no event line at all (no events file, or an empty one)


def _last_event_seq(run_dir):
    """seq of the last complete line of the run's events (events.1.jsonl when events.jsonl is missing), NO_EVENTS when
    the run has no events file (or only empty ones), or None when it cannot be read."""
    for name in (EVENTS_NAME, ROTATED_NAME):
        p = os.path.join(run_dir, name)
        st = _lstat(p)
        if st is None:
            continue
        if _refuse_link(p):
            return None
        if st.st_size == 0:
            continue
        try:
            with open(p, "rb") as f:
                f.seek(max(0, st.st_size - 2 * LINE_MAX_BYTES))
                tail = f.read()
        except OSError:
            return None
        for line in reversed(tail.split(b"\n")):
            if not line.strip():
                continue
            try:
                seq = json.loads(line.decode("utf-8")).get("seq")
            except (ValueError, AttributeError):
                return None
            return seq if _is_int(seq) else None
        return None
    return NO_EVENTS


def _write_pending(sdir, run_id, lines, spilled=False):
    """sessions/<sk>/pending.json = {"runId", "lines", "spilled"}: the lines this commit is about to append
    (spilled True once a failed append has put them in spill files instead). Best effort."""
    path = os.path.join(sdir, PENDING_NAME)
    if _refuse_link(path):
        return
    try:
        data = json.dumps({"runId": run_id, "lines": lines, "spilled": spilled}, ensure_ascii=False,
                          separators=(",", ":"))
        with open(path, "wb") as f:
            f.write((data + "\n").encode("utf-8", "replace"))
    except (OSError, TypeError, ValueError):
        pass


def _recover(act_path, cfg, sdir, state, hook, now):
    """Re-append the event lines a previous commit lost between its state replace and its append (module docstring).
    Returns the number of lines put back."""
    run = state.get("run") if isinstance(state, dict) else None
    meta = state.get("meta") if isinstance(state, dict) else None
    run_id = run.get("id") if isinstance(run, dict) else None
    last_seq = meta.get("lastSeq") if isinstance(meta, dict) else None
    if not isinstance(run_id, str) or not _RUN_RE.match(run_id) or not _is_int(last_seq) or last_seq < 1:
        return 0
    run_dir = os.path.join(sdir, "runs", run_id)
    if _lstat(run_dir) is not None and not _real_dir(run_dir):
        return 0
    last = _last_event_seq(run_dir) if _lstat(run_dir) is not None else NO_EVENTS
    if last is None or last >= last_seq:
        return 0
    path = os.path.join(sdir, PENDING_NAME)
    pending = None
    try:
        if not _refuse_link(path) and _lstat(path) is not None:
            pending = _read_json(path)
    except (OSError, ValueError):
        pending = None
    lines = pending.get("lines") if isinstance(pending, dict) and pending.get("runId") == run_id else None
    lines = [d for d in lines if isinstance(d, dict) and _is_int(d.get("seq"))] if isinstance(lines, list) else []
    if last == NO_EVENTS and not lines:
        return 0     # no event line and no record of this store's own commit: an imported or older-version state
    seqs = [d["seq"] for d in lines]
    if seqs and pending.get("spilled") is True and max(seqs) == last_seq and (last == NO_EVENTS
                                                                              or min(seqs) <= last + 1):
        return 0     # a failed append put these lines in spill files (AppendFailed is already logged)
    rg_log.error(act_path, hook, "SeqGap", now)
    missing = sorted((d for d in lines if last < d["seq"] <= last_seq), key=lambda d: d["seq"])
    if not missing:
        return 0
    if _append(sdir, run_id, missing, _cfg_int(cfg, "record", "eventsMaxBytes")) is not None:
        return 0
    return len(missing)


def _derived(ev, extra, act_path, hook, now):
    """Event copies for the (action, summary) pairs in extra, at most EXTRA_MAX_LINES (overflow: one log line)."""
    if not isinstance(extra, list):
        return []
    pairs = [p for p in extra if isinstance(p, (list, tuple)) and len(p) == 2
             and (p[0] is None or isinstance(p[0], str)) and isinstance(p[1], str)]
    if len(pairs) > EXTRA_MAX_LINES:
        rg_log.error(act_path, hook, "EmitOverflow", now)
        pairs = pairs[:EXTRA_MAX_LINES]
    out = []
    for action, summary in pairs:
        d = dict(ev)
        d["action"] = action
        d["summary"] = summary
        out.append(d)
    return out


def _commit_locked(act_path, cfg, ctx, ev, mutate, now, sdir, hook, timeout_ms, extra=None):
    state_path = os.path.join(sdir, STATE_NAME)
    existed = _lstat(state_path) is not None
    state = None
    migrated_from = None
    if existed and not _refuse_link(state_path):
        try:
            state = _read_json(state_path)
        except (OSError, ValueError):
            state = None
            rg_log.error(act_path, hook, "CorruptState", now)
    if state is not None:
        before = state.get("schemaVersion", 0) if isinstance(state, dict) else None
        try:
            state = rg_runs.migrate(state)
        except ValueError as e:
            if str(e) == "unsupported":
                return {"runId": None, "seq": None, "spilled": False, "reason": "UnknownVersion",
                        "migratedFrom": None}
            state = None
            rg_log.error(act_path, hook, "CorruptState", now)
        else:
            if before != rg_runs.SCHEMA_VERSION:
                migrated_from = before

    if existed and isinstance(state, dict):
        _recover(act_path, cfg, sdir, state, hook, now)
    old_id = state["run"].get("id") if isinstance(state, dict) and isinstance(state.get("run"), dict) else None
    new_state, closed = rg_runs.ensure_run(state, ctx, now, _cfg_int(cfg, "record", "maxUnits"))
    run_id = new_state["run"]["id"]
    new_run = closed is not None or run_id != old_id

    seq = new_state["meta"]["lastSeq"] + 1
    if mutate is not None:
        out = mutate(new_state, seq)
        new_state = out if isinstance(out, dict) else new_state
    ev["seq"] = seq
    lines = [ev] + _derived(ev, extra, act_path, hook, now)
    for i, d in enumerate(lines[1:], 1):
        d["seq"] = seq + i
    meta = new_state.setdefault("meta", {})
    meta["lastSeq"] = seq + len(lines) - 1
    meta["eventsFile"] = "runs/%s/%s" % (run_id, EVENTS_NAME)
    meta["writer"] = rg_runs.WRITER

    _write_pending(sdir, run_id, lines)
    if not _write_state(state_path, new_state):
        rg_log.error(act_path, hook, "SymlinkRefused" if _refuse_link(state_path) else "ReplaceFailed", now)
        for d in lines:
            _spill_in_run(sdir, run_id, d, None)
        return {"runId": run_id, "seq": None, "spilled": True, "reason": "ReplaceFailed", "migratedFrom": None}

    result = {"runId": run_id, "seq": seq, "spilled": False, "reason": None, "migratedFrom": migrated_from}
    failure = _append(sdir, run_id, lines, _cfg_int(cfg, "record", "eventsMaxBytes"))
    if failure is not None:
        rg_log.error(act_path, hook, failure, now)
        for d in lines:
            _spill_in_run(sdir, run_id, d, d["seq"])
        _write_pending(sdir, run_id, lines, spilled=True)
        result = {"runId": run_id, "seq": seq, "spilled": True, "reason": "AppendFailed",
                  "migratedFrom": migrated_from}

    if new_run:
        try:
            _retain_runs(sdir, _cfg_int(cfg, "record", "keepRuns"), run_id, now)
        except OSError:
            pass
    if not existed:
        try:
            _retain_sessions(act_path, os.path.basename(sdir), _cfg_int(cfg, "record", "keepSessions"),
                             timeout_ms, now)
        except OSError:
            pass
    return result


# ---------------------------------------------------------------- documents beside the state (act-prd-phase2c D-2c-11)

DOC_NAMES = ("claims.json", "meta.json")   # meta.json: act-wide SessionStart bookkeeping (record.py)
DOC_LOCK_SUFFIX = ".lock"


def _doc_out(ok, result=None, reset=False, notice=None):
    return {"ok": ok, "result": result, "reset": reset, "notice": notice}


def _read_doc(path, max_bytes):
    """(doc, reset): a missing file is ({}, False); unreadable, oversized, broken or non-object JSON is ({}, True)."""
    if _lstat(path) is None:
        return {}, False
    try:
        with open(path, "rb") as f:
            data = f.read(max_bytes + 1)
        if len(data) > max_bytes:
            return {}, True
        doc = json.loads(data.decode("utf-8"))
    except (OSError, ValueError):
        return {}, True
    return (doc, False) if isinstance(doc, dict) else ({}, True)


def update_doc(act, name, mutate, now, timeout_ms=200, max_bytes=65536):
    """Locked read -> pure mutate -> atomic replace of <act>/<name> (design 2.3(i), D-2c-11). Never raises.

    name must be in DOC_NAMES. The lock is <act>/<name>.lock (OS byte lock, lock()). The act directory is never
    created. A symbolic link (or non-regular file) at the document or its tmp is never read or written. A missing
    document reads as {}; a broken, oversized or non-object one reads as {} with reset True. mutate(doc) returns
    (doc2, result); doc2 must be a JSON object whose serialization is at most max_bytes, else nothing is written.
    The write is _write_state (tmp + os.replace with PermissionError retries).
    Returns {"ok", "result", "reset", "notice"}; notice is "ClaimsLockTimeout" (lock not acquired within timeout_ms),
    "ClaimsWriteFail" (refused link, mutate failure, oversized or failed write), "ClaimsReset" (the document was
    reset and then written) or None. `now` is part of the contract for callers; the document content is mutate's.
    """
    try:
        if name not in DOC_NAMES or not callable(mutate) or not _is_int(max_bytes) or max_bytes < 2:
            return _doc_out(False)
        if not _real_dir(act):
            return _doc_out(False)
        path = os.path.join(act, name)
        try:
            held = lock(path + DOC_LOCK_SUFFIX, timeout_ms)
            held.__enter__()
        except LockTimeout:
            return _doc_out(False, notice="ClaimsLockTimeout")
        except OSError:
            return _doc_out(False, notice="ClaimsWriteFail")
        try:
            return _update_doc_locked(path, mutate, max_bytes)
        finally:
            held.__exit__(None, None, None)
    except Exception:
        return _doc_out(False, notice="ClaimsWriteFail")


def _update_doc_locked(path, mutate, max_bytes):
    if _refuse_link(path) or _refuse_link(path + ".tmp"):
        return _doc_out(False, notice="ClaimsWriteFail")
    doc, reset = _read_doc(path, max_bytes)
    try:
        out = mutate(doc)
        doc2, result = out
    except Exception:
        return _doc_out(False, reset=reset, notice="ClaimsWriteFail")
    if not isinstance(doc2, dict):
        return _doc_out(False, result, reset, "ClaimsWriteFail")
    try:
        size = len((json.dumps(doc2, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8", "replace"))
    except (TypeError, ValueError):
        return _doc_out(False, result, reset, "ClaimsWriteFail")
    if size > max_bytes or not _write_state(path, doc2):
        return _doc_out(False, result, reset, "ClaimsWriteFail")
    return _doc_out(True, result, reset, "ClaimsReset" if reset else None)
