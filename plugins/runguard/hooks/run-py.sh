#!/bin/sh
# Python launcher for the runguard hooks (POSIX sh built-ins only: no extra process before the interpreter).
#   sh run-py.sh [--fail-closed] <script.py> [args...]
# Picks python3, then python, then py -3 (Windows launcher), and starts it at once (no "--version" probe per call).
# On Windows ($OS = Windows_NT, or $OSTYPE msys / cygwin) a candidate under a WindowsApps folder (the Microsoft Store
# alias, often a stub that only opens the Store) is passed over: PATH is searched past it. Only when nothing else is
# found is a WindowsApps candidate used, and then only if its "--version" succeeds (a real Store install).
# A relative <script.py> is taken from this launcher's folder. stdin, stdout and stderr pass through.
# Exit code:
#   otherwise      the interpreter is exec'd, so its exit code is the hook's
#   --fail-closed  the interpreter is run as a child instead (sh waits, the streams are inherited) and its exit code is
#                  checked: 0 and 2 (the gate's own verdicts) pass through; any other code (126, 127, 9009, a Store
#                  stub's, "py -3" with no runtime, a crash) means the gate did not run, so the hook ends with exit 2
#                  and the G0 reason on stderr (or quietly with RUNGUARD=off / RUNGUARD_GATE=off, as below). A
#                  candidate found on PATH that cannot run Python thus still blocks, whatever onFailure does.
# No interpreter found:
#   --fail-closed  the shell safety gate: exit 2 with the reason on stderr, unless RUNGUARD=off or RUNGUARD_GATE=off
#                  (the documented switches) is set, which ends quietly like the gate itself would
#   otherwise      exit 0 quietly (recording, edit and breaker hooks are fail-open)

fail_closed=0
if [ "${1-}" = "--fail-closed" ]; then
  fail_closed=1
  shift
fi
script="${1-}"
[ $# -gt 0 ] && shift

here="${0%/*}"
[ "$here" = "$0" ] && here="${0%\\*}"
[ "$here" = "$0" ] && here="."
case "$script" in
  */* | *\\*) ;;
  ?*) script="$here/$script" ;;
esac

is_windows=0
case "${OS-}" in Windows_NT) is_windows=1 ;; esac
case "${OSTYPE-}" in msys* | cygwin* | win*) is_windows=1 ;; esac

is_store() {
  case "$1" in
    *[Ww][Ii][Nn][Dd][Oo][Ww][Ss][Aa][Pp][Pp][Ss]/* | *[Ww][Ii][Nn][Dd][Oo][Ww][Ss][Aa][Pp][Pp][Ss]\\*) return 0 ;;
  esac
  return 1
}

# find_win NAME: first $d/NAME.exe or $d/NAME on PATH outside WindowsApps -> $found (a PATH walk, like command -v)
find_win() {
  found=""
  old_ifs="$IFS"
  IFS=":"
  set -f
  for d in $PATH; do
    [ -n "$d" ] || d="."
    is_store "$d/" && continue
    for f in "$d/$1.exe" "$d/$1"; do
      if [ -f "$f" ] && [ -x "$f" ]; then
        found="$f"
        IFS="$old_ifs"
        set +f
        return 0
      fi
    done
  done
  IFS="$old_ifs"
  set +f
  return 1
}

is_off() {
  v="$1"
  while :; do
    case "$v" in
      " "*) v="${v# }" ;;
      *" ") v="${v% }" ;;
      *) break ;;
    esac
  done
  case "$v" in
    [Oo][Ff][Ff]) return 0 ;;
  esac
  return 1
}

# launch <interpreter> [args...]: exec it, or under --fail-closed run it and map a failed start to exit 2
launch() {
  if [ "$fail_closed" = 0 ]; then
    exec "$@"
  fi
  "$@"
  rc=$?
  case "$rc" in
    0 | 2) exit "$rc" ;;
  esac
  if is_off "${RUNGUARD-}" || is_off "${RUNGUARD_GATE-}"; then
    exit 0
  fi
  echo "[runguard] G0 the Python interpreter ($1) did not finish the shell safety gate (exit code $rc), so this command is blocked. Put a working Python 3 on PATH, or set RUNGUARD_GATE=off and restart to bypass." >&2
  exit 2
}

if [ "$is_windows" = 0 ]; then
  for c in python3 python; do
    if command -v "$c" >/dev/null 2>&1; then
      launch "$c" "$script" "$@"
    fi
  done
else
  for c in python3 python; do
    if find_win "$c"; then
      launch "$found" "$script" "$@"
    fi
  done
fi
if command -v py >/dev/null 2>&1; then
  launch py -3 "$script" "$@"
fi
if [ "$is_windows" = 1 ]; then
  for c in python3 python; do              # last resort: a WindowsApps alias that really runs (a Store install)
    if command -v "$c" >/dev/null 2>&1 && "$c" --version >/dev/null 2>&1 </dev/null; then
      launch "$c" "$script" "$@"
    fi
  done
fi

if [ "$fail_closed" = 1 ]; then
  if is_off "${RUNGUARD-}" || is_off "${RUNGUARD_GATE-}"; then
    exit 0
  fi
  echo "[runguard] G0 no Python 3 interpreter found (python3, python, py -3): the shell safety gate cannot run, so this command is blocked. Install Python 3 on PATH, or set RUNGUARD_GATE=off and restart to bypass." >&2
  exit 2
fi
exit 0
