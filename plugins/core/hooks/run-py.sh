#!/bin/sh
# Python launcher for this plugin's hooks (POSIX sh builtins only: no external command, no subshell).
#   sh run-py.sh [--fail-closed] <script.py> [args...]
# Picks python3, then python, then py -3 (Windows launcher) by PATH lookup alone: no candidate is started to probe
# it, so a hook call costs one interpreter start.
#   other systems  the first python3 / python that command -v finds is exec'd
#   Windows        (OS=Windows_NT, MSYSTEM set, or an msys/cygwin OSTYPE) PATH is walked and a python3/python under a
#                  WindowsApps folder is skipped: that is where the Microsoft Store stubs live, which do not run
#                  Python. Only when nothing else is found is such a WindowsApps candidate tried with "--version"
#                  (a real Store-installed Python lives there too), so that probe costs time only on those machines.
# A relative <script.py> is taken from this launcher's folder. stdin, stdout and stderr pass through.
# Exit code:
#   otherwise      the interpreter is exec'd, so its exit code is the hook's
#   --fail-closed  the interpreter is run as a child instead (sh waits, the streams are inherited) and its exit code is
#                  checked: 0 and 2 (the script's own verdicts) pass through; any other code (126, 127, 9009, a Store
#                  stub's or "py -3" with no runtime, a crash) means the check did not run, so the hook ends with exit 2
#                  and the reason on stderr. A candidate found on PATH that cannot run Python thus still blocks.
# No interpreter found:
#   --fail-closed  exit 2 with the reason on stderr (blocking hooks such as the secret-file guard stay closed)
#   otherwise      exit 0 quietly (advisory hooks are skipped)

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

name="${script##*/}"
name="${name##*\\}"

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
  echo "[core] Python 인터프리터($1)가 ${name} 검사를 끝내지 못했으므로(종료 코드 ${rc}) 안전을 위해 이 작업을 막았습니다. 실행되는 Python 3을 PATH에 두면 풀립니다." >&2
  exit 2
}

win=0
[ "${OS-}" = "Windows_NT" ] && win=1
[ -n "${MSYSTEM-}" ] && win=1
case "${OSTYPE-}" in
  msys* | cygwin* | win*) win=1 ;;
esac

if [ "$win" = 0 ]; then
  if command -v python3 >/dev/null 2>&1; then
    launch python3 "$script" "$@"
  elif command -v python >/dev/null 2>&1; then
    launch python "$script" "$@"
  elif command -v py >/dev/null 2>&1; then
    launch py -3 "$script" "$@"
  fi
else
  # win_find <name>: sets hit to the first <name>[.exe] on PATH outside a WindowsApps folder; the first one inside
  # such a folder is kept in store_hit for the last-resort probe.
  store_hit=""
  win_find() {
    hit=""
    set -f
    old_ifs=$IFS
    IFS=:
    for d in $PATH; do
      [ -n "$d" ] || d=.
      for n in "$1" "$1.exe"; do
        [ -f "$d/$n" ] && [ -x "$d/$n" ] || continue
        case "$d/" in
          *[/\\][Ww][Ii][Nn][Dd][Oo][Ww][Ss][Aa][Pp][Pp][Ss][/\\]*)
            [ -n "$store_hit" ] || store_hit="$d/$n"
            ;;
          *)
            hit="$d/$n"
            break 2
            ;;
        esac
      done
    done
    IFS=$old_ifs
    set +f
    [ -n "$hit" ]
  }
  if win_find python3; then
    launch "$hit" "$script" "$@"
  elif win_find python; then
    launch "$hit" "$script" "$@"
  elif command -v py >/dev/null 2>&1; then
    launch py -3 "$script" "$@"
  elif [ -n "$store_hit" ] && "$store_hit" --version >/dev/null 2>&1 </dev/null; then
    launch "$store_hit" "$script" "$@"
  fi
fi

if [ "$fail_closed" = 1 ]; then
  echo "[core] Python 인터프리터(python3 / python / py -3)를 찾지 못해 ${name} 검사를 실행할 수 없으므로 안전을 위해 이 작업을 막았습니다. Python 3을 설치해 PATH에 두면 풀립니다." >&2
  exit 2
fi
exit 0
