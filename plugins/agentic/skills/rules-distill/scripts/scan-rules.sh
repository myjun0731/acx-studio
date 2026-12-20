#!/usr/bin/env bash
# scan-rules.sh — enumerate rule files and extract H2 heading index
# Usage: scan-rules.sh [RULES_DIR]
# Output: JSON to stdout
#
# Environment:
#   RULES_DISTILL_DIR  Override ~/.claude/rules (for testing only)

set -euo pipefail

if ! command -v jq >/dev/null 2>&1; then
  echo "rules-distill: jq is required (https://jqlang.org/download/). Install it and rerun." >&2
  exit 2
fi

RULES_DIR="${RULES_DISTILL_DIR:-${1:-$HOME/.claude/rules}}"

if [[ ! -d "$RULES_DIR" ]]; then
  jq -n --arg path "$RULES_DIR" '{"error":"rules directory not found","path":$path}' >&2
  exit 1
fi

# Collect all .md files (excluding _archived/)
files=()
while IFS= read -r f; do
  files+=("$f")
done < <(find "$RULES_DIR" -name '*.md' -not -path '*/_archived/*' -print | sort)

total=${#files[@]}

tmpdir=$(mktemp -d)
_rules_cleanup() { rm -rf "$tmpdir"; }
trap _rules_cleanup EXIT

for i in "${!files[@]}"; do
  file="${files[$i]}"
  if [[ -n "${HOME:-}" && "$file" == "$HOME"/* ]]; then rel_path="~${file#"$HOME"}"; else rel_path="$file"; fi

  # Extract H2 headings (## Title) into a JSON array via jq. tr drops a CRLF file's CR:
  # sed is not used for that: BSD/macOS sed has no "\r" escape and can match a literal "r".
  headings_json=$({ grep -E '^## ' "$file" 2>/dev/null || true; } | tr -d '\r' | sed 's/^## //' | jq -R . | jq -s '.')

  # Get line count
  line_count=$(wc -l < "$file" | tr -d ' ')

  jq -n \
    --arg path "$rel_path" \
    --arg file "$(basename "$file")" \
    --argjson lines "$line_count" \
    --argjson headings "$headings_json" \
    '{path:$path,file:$file,lines:$lines,headings:$headings}' \
    > "$tmpdir/$(printf '%06d' "$i").json"  # zero-padded so the glob below keeps sorted order
done

if [[ ${#files[@]} -eq 0 ]]; then
  jq -n --arg dir "$RULES_DIR" '{rules_dir:$dir,total:0,rules:[]}'
else
  # Index on stdin, file list through cat: an --argjson value or a long jq argument list
  # exceeds the command-line limit (32 KiB for a native jq.exe on Windows).
  cat "$tmpdir"/*.json | jq -s \
    --arg dir "$RULES_DIR" \
    --argjson total "$total" \
    '{rules_dir:$dir,total:$total,rules:.}'
fi
