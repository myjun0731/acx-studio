#!/usr/bin/env bash
# scan-skills.sh — enumerate skill files, extract frontmatter and UTC mtime
# Usage: scan-skills.sh [CWD_SKILLS_DIR] [EXTRA_SKILLS_DIR ...]
# Output: JSON to stdout
#
# When CWD_SKILLS_DIR is omitted, defaults to $PWD/.claude/skills so the
# script always picks up project-level skills without relying on the caller.
# Each EXTRA_SKILLS_DIR (e.g. an installed plugin's skills/ directory) is
# scanned too; personal and project skills are always included.
#
# Environment:
#   RULES_DISTILL_GLOBAL_DIR   Override ~/.claude/skills (for testing only;
#                              do not set in production — intended for bats tests)
#   RULES_DISTILL_PROJECT_DIR  Override project dir detection (for testing only)

set -euo pipefail

if ! command -v jq >/dev/null 2>&1; then
  echo "rules-distill: jq is required (https://jqlang.org/download/). Install it and rerun." >&2
  exit 2
fi

GLOBAL_DIR="${RULES_DISTILL_GLOBAL_DIR:-$HOME/.claude/skills}"
CWD_SKILLS_DIR="${RULES_DISTILL_PROJECT_DIR:-${1:-$PWD/.claude/skills}}"
EXTRA_DIRS=("${@:2}")
# Validate CWD_SKILLS_DIR looks like a .claude/skills path (defense-in-depth).
# Only warn when the path exists — a nonexistent path poses no traversal risk.
if [[ -n "$CWD_SKILLS_DIR" && -d "$CWD_SKILLS_DIR" && "$CWD_SKILLS_DIR" != */.claude/skills* ]]; then
  echo "Warning: CWD_SKILLS_DIR does not look like a .claude/skills path: $CWD_SKILLS_DIR" >&2
fi

# Extract a frontmatter field (handles both quoted and unquoted single-line values).
# Does NOT support multi-line YAML blocks (| or >) or nested YAML keys.
extract_field() {
  local file="$1" field="$2"
  awk -v f="$field" '
    BEGIN { fm=0 }
    { sub(/\r$/, "") }   # CRLF files: Linux/BSD awk keep the CR, so "---" would not match
    /^---$/ { fm++; next }
    fm==1 {
      n = length(f) + 2
      if (substr($0, 1, n) == f ": ") {
        val = substr($0, n+1)
        gsub(/^"/, "", val)
        gsub(/"$/, "", val)
        print val
        exit
      }
    }
    fm>=2 { exit }
  ' "$file"
}

# Get file mtime in UTC ISO8601 (portable: GNU and BSD)
get_mtime() {
  local file="$1"
  local secs
  secs=$(stat -c %Y "$file" 2>/dev/null || stat -f %m "$file" 2>/dev/null) || return 1
  date -u -d "@$secs" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null ||
  date -u -r "$secs" +%Y-%m-%dT%H:%M:%SZ
}

# Scan a directory and produce a JSON array of skill objects
scan_dir_to_json() {
  local dir="$1"

  local tmpdir
  tmpdir=$(mktemp -d)
  local _scan_tmpdir="$tmpdir"
  _scan_cleanup() { rm -rf "$_scan_tmpdir"; }
  trap _scan_cleanup RETURN

  local i=0
  while IFS= read -r file; do
    local name desc mtime dp
    name=$(extract_field "$file" "name")
    desc=$(extract_field "$file" "description")
    mtime=$(get_mtime "$file")
    if [[ "$file" == "$HOME"/* ]]; then dp="~${file#"$HOME"}"; else dp="$file"; fi  # bash 5.2+ expands ~ in ${x/#a/~}

    jq -n \
      --arg path "$dp" \
      --arg name "$name" \
      --arg description "$desc" \
      --arg mtime "$mtime" \
      '{path:$path,name:$name,description:$description,mtime:$mtime}' \
      > "$tmpdir/$(printf '%06d' "$i").json"  # zero-padded so the glob below keeps sorted order
    i=$((i+1))
  done < <(find "$dir" -name "SKILL.md" -type f 2>/dev/null | sort)

  if [[ $i -eq 0 ]]; then
    echo "[]"
  else
    # cat, not jq, takes the file list: a native jq.exe has a 32 KiB command-line limit on Windows.
    cat "$tmpdir"/*.json | jq -s '.'
  fi
}

# --- Main ---

global_found="false"
global_count=0
global_skills="[]"

if [[ -d "$GLOBAL_DIR" ]]; then
  global_found="true"
  global_skills=$(scan_dir_to_json "$GLOBAL_DIR")
  global_count=$(echo "$global_skills" | jq 'length')
fi

project_found="false"
project_path=""
project_count=0
project_skills="[]"

# Resolve directories so the same folder is never scanned twice (e.g. running from $HOME makes the
# project skills dir identical to ~/.claude/skills).
real_dir() { (CDPATH= cd -- "$1" 2>/dev/null && pwd -P); }
scanned_dirs=()
[[ -d "$GLOBAL_DIR" ]] && scanned_dirs+=("$(real_dir "$GLOBAL_DIR")")
already_scanned() {
  local r; r=$(real_dir "$1")
  for s in ${scanned_dirs[@]+"${scanned_dirs[@]}"}; do [[ "$s" == "$r" ]] && return 0; done
  return 1
}

if [[ -n "$CWD_SKILLS_DIR" && -d "$CWD_SKILLS_DIR" ]] && already_scanned "$CWD_SKILLS_DIR"; then
  echo "Note: project skills dir is the same folder as $GLOBAL_DIR; scanned once" >&2
elif [[ -n "$CWD_SKILLS_DIR" && -d "$CWD_SKILLS_DIR" ]]; then
  scanned_dirs+=("$(real_dir "$CWD_SKILLS_DIR")")
  project_found="true"
  project_path="$CWD_SKILLS_DIR"
  project_skills=$(scan_dir_to_json "$CWD_SKILLS_DIR")
  project_count=$(echo "$project_skills" | jq 'length')
fi

extra_paths=()
extra_count=0
extra_skills="[]"

for dir in ${EXTRA_DIRS[@]+"${EXTRA_DIRS[@]}"}; do
  if [[ ! -d "$dir" ]]; then
    echo "Warning: extra skills directory not found, skipped: $dir" >&2
    continue
  fi
  if already_scanned "$dir"; then
    echo "Note: extra skills directory already scanned, skipped: $dir" >&2
    continue
  fi
  scanned_dirs+=("$(real_dir "$dir")")
  extra_paths+=("$dir")
  dir_skills=$(scan_dir_to_json "$dir")
  # Feed jq on stdin: Windows jq.exe cannot open the /proc/<pid>/fd/N path that <(...) produces.
  extra_skills=$(printf '%s\n%s\n' "$extra_skills" "$dir_skills" | jq -s 'add')
done
extra_count=$(echo "$extra_skills" | jq 'length')
if ((${#extra_paths[@]})); then
  extra_paths_json=$(printf '%s\n' "${extra_paths[@]}" | jq -R . | jq -s .)
else
  extra_paths_json="[]"
fi

# Merge global + project + extra skills into one array
all_skills=$(printf '%s\n%s\n%s\n' "$global_skills" "$project_skills" "$extra_skills" | jq -s 'add')

# The inventory goes in on stdin, not as an --argjson value: with several plugins' skills it
# exceeds the command-line limit (32 KiB for a native jq.exe on Windows) and the scan failed.
printf '%s\n' "$all_skills" | jq \
  --arg global_found "$global_found" \
  --argjson global_count "$global_count" \
  --arg project_found "$project_found" \
  --arg project_path "$project_path" \
  --argjson project_count "$project_count" \
  --argjson extra_paths "$extra_paths_json" \
  --argjson extra_count "$extra_count" \
  '{
    scan_summary: {
      global: { found: ($global_found == "true"), count: $global_count },
      project: { found: ($project_found == "true"), path: $project_path, count: $project_count },
      extra: { paths: $extra_paths, count: $extra_count }
    },
    skills: .
  }'
