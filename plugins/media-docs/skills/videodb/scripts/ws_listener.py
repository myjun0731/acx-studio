#!/usr/bin/env python3
"""
WebSocket event listener for VideoDB with auto-reconnect and graceful shutdown.

Usage:
  python scripts/ws_listener.py [OPTIONS] [output_dir]

Arguments:
  output_dir  Directory for output files (default: $VIDEODB_EVENTS_DIR, else
              XDG_STATE_HOME/videodb or ~/.local/state/videodb). Only the shell
              environment decides this; a .env file is read for the API key only.

Options:
  --clear     Clear the events file before starting (use when starting a new session)
  --stop      Stop the listener that owns output_dir and remove its PID and ID files
              (works on Windows too, where `kill "$(cat videodb_ws_pid)"` from Git Bash
              cannot reach a native process)

Output files:
  <output_dir>/videodb_events.jsonl  - All WebSocket events (JSONL format)
  <output_dir>/videodb_ws_id         - WebSocket connection ID (removed when the connection
                                       drops and when the listener exits; a hard kill such as
                                       SIGKILL or TerminateProcess can leave it behind)
  <output_dir>/videodb_ws_pid        - Process ID for easy termination
  <output_dir>/videodb_ws.lock       - Held while a listener runs, so a second listener on the
                                       same directory refuses to start (released by the OS even
                                       after a hard kill)

Output (stdout, for parsing):
  WS_ID=<connection_id>   printed each time a connection is established. The first one is the
                          first line of stdout (logs go to stderr), even when earlier connection
                          attempts failed; a later one means the listener reconnected and the
                          earlier ID is dead.

Exit status: 0 after a requested shutdown, 1 when the retries are exhausted or another
listener already owns the directory.

Works on Python 3.8+ (the minimum the videodb SDK supports).

Examples:
  python scripts/ws_listener.py &                                 # Run in background
  python scripts/ws_listener.py --clear                           # Clear events and start fresh
  python scripts/ws_listener.py --clear /tmp/mydir                # Custom dir with clear
  python scripts/ws_listener.py --stop                            # Stop the listener (any OS)
"""
from __future__ import annotations

import os
import sys
import json
import time
import atexit
import signal
import asyncio
import logging
import contextlib
from datetime import datetime, timezone
from pathlib import Path

# A transcript can hold characters the console code page lacks (cp949 has no "é" or emoji);
# replace them instead of letting print() raise and kill the listener.
for _stream in (sys.stdout, sys.stderr):
    with contextlib.suppress(AttributeError, ValueError):
        _stream.reconfigure(errors="replace")

# The output location comes from the shell environment only. Snapshot it before .env is
# loaded, so a project (or parent directory) .env cannot move the files away from the
# STATE_DIR the documented shell commands compute.
_SHELL_ENV = {name: os.environ.get(name) for name in ("VIDEODB_EVENTS_DIR", "XDG_STATE_HOME")}

# Retry config
MAX_RETRIES = 10
INITIAL_BACKOFF = 1  # seconds
MAX_BACKOFF = 60     # seconds
# A connection that stayed up this long was healthy: its close (an idle timeout, say)
# starts a fresh retry budget instead of counting toward MAX_RETRIES.
STABLE_CONNECTION_SECONDS = 60

# Windows: deleting or replacing a file that another process has open fails with
# PermissionError (CPython and most tools open files without FILE_SHARE_DELETE).
FILE_OP_RETRIES = 20
FILE_OP_RETRY_DELAY = 0.1  # seconds
STOP_WAIT_SECONDS = 10

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(message)s",
    datefmt="%H:%M:%S",
)
LOGGER = logging.getLogger(__name__)


def default_output_dir() -> Path:
    """Return a private per-user state directory for listener artifacts."""
    xdg_state_home = _SHELL_ENV["XDG_STATE_HOME"]
    if xdg_state_home:
        return Path(xdg_state_home) / "videodb"
    return Path.home() / ".local" / "state" / "videodb"


def ensure_private_dir(path: Path, dedicated: bool) -> Path:
    """Create the listener state directory with private permissions.

    An existing directory the user named keeps its permissions (it may be a project or
    shared directory); only a directory created here, or the dedicated default state
    directory, is narrowed to 0700.
    """
    created = not path.exists()
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    if created or dedicated:
        try:
            path.chmod(0o700)
        except OSError:
            pass
    return path


def parse_args() -> tuple[bool, bool, Path]:
    clear = False
    stop = False
    output_dir: str | None = None

    for arg in sys.argv[1:]:
        if arg == "--clear":
            clear = True
        elif arg == "--stop":
            stop = True
        elif arg.startswith("-"):
            raise SystemExit(f"Unknown flag: {arg}")
        else:
            output_dir = arg

    if output_dir is not None:
        return clear, stop, ensure_private_dir(Path(output_dir), dedicated=False)
    events_dir = _SHELL_ENV["VIDEODB_EVENTS_DIR"]
    if events_dir:
        return clear, stop, ensure_private_dir(Path(events_dir), dedicated=False)
    return clear, stop, ensure_private_dir(default_output_dir(), dedicated=True)


CLEAR_EVENTS, STOP_LISTENER, OUTPUT_DIR = parse_args()
EVENTS_FILE = OUTPUT_DIR / "videodb_events.jsonl"
WS_ID_FILE = OUTPUT_DIR / "videodb_ws_id"
PID_FILE = OUTPUT_DIR / "videodb_ws_pid"
LOCK_FILE = OUTPUT_DIR / "videodb_ws.lock"

_lock_handle = None  # open file object holding the single-instance lock


def _private_open(path: Path, mode: str):
    """Open a listener file so that only this user can read or write it.

    The output directory may be one the user named (kept as it is, see ensure_private_dir), so
    the files get 0600 on their own: a new file is created with it, an existing one is narrowed
    to it. Windows has no mode bits here; the file inherits the directory's ACL.
    """
    flags = {"a": os.O_APPEND | os.O_CREAT | os.O_WRONLY, "w": os.O_TRUNC | os.O_CREAT | os.O_WRONLY,
             "a+": os.O_APPEND | os.O_CREAT | os.O_RDWR}[mode]
    fd = os.open(path, flags | getattr(os, "O_NOFOLLOW", 0), 0o600)
    if os.name != "nt":
        with contextlib.suppress(OSError):
            os.fchmod(fd, 0o600)
    return os.fdopen(fd, mode, encoding="utf-8")


def _write_private(path: Path, text: str):
    with _private_open(path, "w") as f:
        f.write(text)


def _pid_file_trusted() -> bool:
    """POSIX: the PID file belongs to this user and nobody else can write it, so --stop does not
    signal a PID another user planted. Windows has no such bits to check."""
    if os.name == "nt":
        return True
    try:
        st = PID_FILE.lstat()
    except OSError:
        return False
    import stat as _stat

    return (_stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid()
            and not st.st_mode & (_stat.S_IWGRP | _stat.S_IWOTH))


def log(msg: str):
    """Log with timestamp."""
    LOGGER.info("%s", msg)


def _try_lock(handle) -> bool:
    """Take a non-blocking exclusive lock on handle; False when another process holds it."""
    try:
        if os.name == "nt":
            import msvcrt

            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return False
    return True


def _unlock(handle):
    with contextlib.suppress(OSError):
        if os.name == "nt":
            import msvcrt

            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _open_lock_file():
    handle = _private_open(LOCK_FILE, "a+")
    if os.name == "nt" and handle.tell() == 0:
        handle.write("\n")  # msvcrt locks a byte range; give it a byte to lock
        handle.flush()
    return handle


def acquire_instance_lock() -> bool:
    """Hold the directory lock for the life of this process (the OS drops it on any exit)."""
    global _lock_handle
    handle = _open_lock_file()
    if not _try_lock(handle):
        handle.close()
        return False
    _lock_handle = handle
    return True


def listener_running() -> bool:
    """True while some listener holds the directory lock."""
    handle = _open_lock_file()
    try:
        if _try_lock(handle):
            _unlock(handle)
            return False
        return True
    finally:
        handle.close()


def read_pid() -> int | None:
    try:
        return int(PID_FILE.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        return None


def append_event(event: dict):
    """Append event to JSONL file with timestamps."""
    now = datetime.now(timezone.utc)
    event["ts"] = now.isoformat()
    event["unix_ts"] = now.timestamp()
    with _private_open(EVENTS_FILE, "a") as f:
        f.write(json.dumps(event) + "\n")


def write_pid():
    """Write PID file for easy process management."""
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    _write_private(PID_FILE, str(os.getpid()))


def _retry_file_op(op) -> bool:
    """Run op(), retrying briefly while another process holds the file open."""
    for attempt in range(FILE_OP_RETRIES):
        try:
            op()
            return True
        except PermissionError:
            if attempt + 1 < FILE_OP_RETRIES:
                time.sleep(FILE_OP_RETRY_DELAY)
    return False


def remove_ws_id():
    """Remove the connection ID file so readers never pick up a dead ID."""
    if _retry_file_op(lambda: WS_ID_FILE.unlink(missing_ok=True)):
        return
    # Still open elsewhere: an open file can usually still be written, so empty it.
    try:
        _write_private(WS_ID_FILE, "")
        LOGGER.warning("Could not remove %s (in use); emptied it instead", WS_ID_FILE)
    except OSError as exc:
        LOGGER.warning("Could not remove %s; it may hold a dead ID: %s", WS_ID_FILE, exc)


def clear_events():
    """Start a new session with an empty events file, even while a reader holds it open."""
    if _retry_file_op(lambda: EVENTS_FILE.unlink(missing_ok=True)):
        log("Cleared events file")
        return
    try:
        _private_open(EVENTS_FILE, "w").close()  # truncate in place
        log("Events file is in use; truncated it instead")
    except OSError as exc:
        raise SystemExit(f"Could not clear {EVENTS_FILE} (close the program reading it): {exc}")


def write_ws_id(ws_id: str):
    """Publish the live connection ID atomically (readers never see a partial ID)."""
    tmp_id_file = WS_ID_FILE.with_suffix(".tmp")
    _write_private(tmp_id_file, ws_id)
    if _retry_file_op(lambda: os.replace(tmp_id_file, WS_ID_FILE)):
        return
    try:
        tmp_id_file.unlink(missing_ok=True)
        _write_private(WS_ID_FILE, ws_id)  # target still open elsewhere: write it in place
        LOGGER.warning("%s was in use; wrote the ID in place", WS_ID_FILE)
    except OSError as exc:
        LOGGER.warning(
            "Could not write %s (the live ID is the latest WS_ID= line on stdout): %s",
            WS_ID_FILE, exc,
        )


def cleanup_pid():
    """Remove this listener's PID file and connection ID file on exit."""
    if _lock_handle is None:
        return  # never owned the directory: the files belong to another listener
    remove_ws_id()
    if read_pid() == os.getpid():
        try:
            PID_FILE.unlink(missing_ok=True)
        except OSError as exc:
            LOGGER.debug("Failed to remove PID file %s: %s", PID_FILE, exc)


def stop_listener() -> int:
    """Stop the listener that owns OUTPUT_DIR; return the exit status for --stop."""
    if not listener_running():
        remove_ws_id()
        with contextlib.suppress(OSError):
            PID_FILE.unlink(missing_ok=True)
        print(f"No listener is running in {OUTPUT_DIR}; removed stale files", flush=True)
        return 0
    pid = read_pid()
    if pid is None:
        print(f"A listener holds {LOCK_FILE} but {PID_FILE} is missing", file=sys.stderr)
        return 1
    if not _pid_file_trusted():
        print(f"{PID_FILE} is not a regular file owned by you and writable only by you; not signalling PID {pid}",
              file=sys.stderr)
        return 1
    try:
        # POSIX: SIGTERM runs the listener's own cleanup. Windows: this is TerminateProcess,
        # so the cleanup below removes the files once the lock is released.
        os.kill(pid, signal.SIGTERM)
    except OSError as exc:
        print(f"Could not stop listener PID {pid}: {exc}", file=sys.stderr)
        return 1
    deadline = time.monotonic() + STOP_WAIT_SECONDS
    while listener_running():
        if time.monotonic() > deadline:
            print(f"Listener PID {pid} did not exit within {STOP_WAIT_SECONDS}s", file=sys.stderr)
            return 1
        time.sleep(0.1)
    remove_ws_id()
    with contextlib.suppress(OSError):
        PID_FILE.unlink(missing_ok=True)
    print(f"Stopped listener PID {pid}", flush=True)
    return 0


def is_fatal_error(exc: Exception) -> bool:
    """Return True when retrying would hide a permanent configuration error."""
    if isinstance(exc, (AuthenticationError, PermissionError)):
        return True
    status = getattr(exc, "status_code", None)
    if status in {401, 403}:
        return True
    message = str(exc).lower()
    return "401" in message or "403" in message or "auth" in message


async def listen_with_retry() -> bool:
    """Main listen loop with auto-reconnect and exponential backoff.

    Returns False when the retries are exhausted.
    """
    retry_count = 0
    backoff = INITIAL_BACKOFF

    while retry_count < MAX_RETRIES:
        # Never leave a dead connection ID behind: readers wait for this file
        # to appear, so it must only exist while a connection is live.
        remove_ws_id()
        try:
            conn = videodb.connect()
            ws_wrapper = conn.connect_websocket()
            ws = await ws_wrapper.connect()
            ws_id = ws.connection_id
        except asyncio.CancelledError:
            log("Shutdown requested")
            raise
        except Exception as e:
            if is_fatal_error(e):
                log(f"Fatal configuration error: {e}")
                raise
            if not isinstance(e, RETRYABLE_ERRORS):
                raise
            retry_count += 1
            log(f"Connection error: {e}")

            if retry_count >= MAX_RETRIES:
                break

            log(f"Reconnecting in {backoff}s (attempt {retry_count}/{MAX_RETRIES})...")
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, MAX_BACKOFF)
            continue

        OUTPUT_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        write_ws_id(ws_id)

        # Every connection, not just the first attempt: if the first attempt failed, or after
        # a reconnect, this is the only place a stdout reader learns the live ID.
        print(f"WS_ID={ws_id}", flush=True)
        log(f"Connected (ws_id={ws_id})")
        connected_at = time.monotonic()

        receiver = ws.receive().__aiter__()
        while True:
            try:
                msg = await receiver.__anext__()  # anext() is 3.10+
            except StopAsyncIteration:
                remove_ws_id()  # the ID is dead from here on, including the backoff
                log("Connection closed by server")
            except asyncio.CancelledError:
                log("Shutdown requested")
                raise
            except Exception as e:
                if is_fatal_error(e):
                    log(f"Fatal configuration error: {e}")
                    raise
                if not isinstance(e, RETRYABLE_ERRORS):
                    raise
                remove_ws_id()  # the ID is dead from here on, including the backoff
                log(f"Connection error: {e}")
            else:
                # A connection that delivers events resets the retry budget.
                retry_count = 0
                backoff = INITIAL_BACKOFF
                append_event(msg)
                channel = msg.get("channel", msg.get("event", "unknown"))
                text = msg.get("data", {}).get("text", "")
                if text:
                    print(f"[{channel}] {text[:80]}", flush=True)
                continue

            # The connection ended. A long-lived one was healthy (an idle close is not a
            # failure); a short one counts as a failed attempt, so a server that accepts
            # and then closes at once is retried with backoff, not in a tight loop.
            if time.monotonic() - connected_at >= STABLE_CONNECTION_SECONDS:
                retry_count = 0
                backoff = INITIAL_BACKOFF
            retry_count += 1
            if retry_count >= MAX_RETRIES:
                break
            log(f"Reconnecting in {backoff}s (attempt {retry_count}/{MAX_RETRIES})...")
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, MAX_BACKOFF)
            break

    log(f"Max retries ({MAX_RETRIES}) exceeded, exiting")
    return False


async def main_async() -> bool:
    """Async main with signal handling. Returns False when the listener gave up."""
    loop = asyncio.get_running_loop()
    shutdown_event = asyncio.Event()

    def handle_signal():
        log("Received shutdown signal")
        shutdown_event.set()

    # Register signal handlers. Windows event loops lack add_signal_handler, so fall
    # back to signal.signal there (SIGBREAK is Ctrl+Break). A TerminateProcess kill
    # (taskkill /F, os.kill(pid, SIGTERM) on Windows) cannot be caught by any handler.
    signals = [signal.SIGINT, signal.SIGTERM]
    if hasattr(signal, "SIGBREAK"):
        signals.append(signal.SIGBREAK)
    previous_handlers = {}
    for sig in signals:
        try:
            loop.add_signal_handler(sig, handle_signal)
        except NotImplementedError:
            previous_handlers[sig] = signal.signal(
                sig, lambda _signum, _frame: loop.call_soon_threadsafe(handle_signal)
            )

    # Run listener with cancellation support
    listen_task = asyncio.create_task(listen_with_retry())
    shutdown_task = asyncio.create_task(shutdown_event.wait())

    _done, pending = await asyncio.wait(
        [listen_task, shutdown_task],
        return_when=asyncio.FIRST_COMPLETED,
    )

    ok = True
    if listen_task.done():
        ok = await listen_task is not False

    # Cancel remaining tasks
    for task in pending:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass

    for sig in signals:
        if sig in previous_handlers:
            signal.signal(sig, previous_handlers[sig])
        else:
            with contextlib.suppress(NotImplementedError):
                loop.remove_signal_handler(sig)

    log("Shutdown complete")
    return ok


def main():
    if STOP_LISTENER:
        sys.exit(stop_listener())
    if not acquire_instance_lock():
        pid = read_pid()
        raise SystemExit(
            f"Another listener (PID {pid if pid is not None else 'unknown'}) is already "
            f"running in {OUTPUT_DIR}; stop it with --stop or use another directory"
        )
    remove_ws_id()  # a hard-killed predecessor can leave a dead ID behind
    if CLEAR_EVENTS:
        clear_events()
    write_pid()
    atexit.register(cleanup_pid)  # backstop; the finally below normally runs it and unregisters it
    try:
        ok = asyncio.run(main_async())
    finally:
        atexit.unregister(cleanup_pid)
        cleanup_pid()
    if not ok:
        sys.exit(1)


# The SDK is needed only to listen; --stop works without it.
if not STOP_LISTENER:
    from dotenv import find_dotenv, load_dotenv
    # Search from the working directory (the user's project), not this script's dir.
    load_dotenv(find_dotenv(usecwd=True))

    import videodb
    from videodb.exceptions import AuthenticationError

    try:
        # An abnormal drop surfaces from the receive loop as ConnectionClosedError,
        # which is a websockets exception, not a ConnectionError.
        from websockets.exceptions import ConnectionClosed
    except ImportError:
        ConnectionClosed = ConnectionError

    # OSError covers ConnectionError, TimeoutError and socket errors.
    RETRYABLE_ERRORS = (OSError, ConnectionClosed)


if __name__ == "__main__":
    main()
