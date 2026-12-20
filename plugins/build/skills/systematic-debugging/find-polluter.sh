#!/usr/bin/env bash
# Bisection script to find which test creates unwanted files/state
# Usage: bash find-polluter.sh <file_or_dir_to_check> <test_pattern>
# Example: bash find-polluter.sh 'packages/core/.git' 'src/**/*.test.ts'
# (Run it through bash: the installed copy may not carry the executable bit.)
# Run it from the project root. Each test is judged by comparing the checked
# path before and after it runs, so a path that already exists (for example
# a leftover from an earlier run) does not stop the search: a test is blamed
# when it creates, removes or changes that path.

set -e

if [ $# -ne 2 ]; then
  echo "Usage: bash $0 <file_to_check> <test_pattern>"
  echo "Example: bash $0 'packages/core/.git' 'src/**/*.test.ts'"
  exit 1
fi

POLLUTION_CHECK="$1"
TEST_PATTERN="$2"

echo "🔍 Searching for test that creates: $POLLUTION_CHECK"
echo "Test pattern: $TEST_PATTERN"
echo ""

# Get list of test files (find . emits ./-prefixed paths, so accept the
# pattern written with or without a leading ./)
TEST_PATTERN="${TEST_PATTERN#./}"
# find -path can't match '**/' against zero directory levels, so a pattern
# like src/**/*.test.ts would skip src/top.test.ts; also try the pattern
# with '**/' collapsed to cover files directly under the base directory.
TEST_FILES=$(find . \( -path "./$TEST_PATTERN" -o -path "./${TEST_PATTERN//\*\*\//}" \) | sort -u)
if [ -z "$TEST_FILES" ]; then
  TOTAL=0
else
  TOTAL=$(printf '%s\n' "$TEST_FILES" | wc -l | tr -d ' ')
fi

echo "Found $TOTAL test files"
echo ""

# Print a fingerprint of the checked path: "absent", or every entry under it
# plus a checksum of every file, so creation, removal and content changes all
# show up as a different fingerprint.
snapshot() {
  if [ -e "$POLLUTION_CHECK" ] || [ -L "$POLLUTION_CHECK" ]; then
    echo "present"
    find "$POLLUTION_CHECK" -print 2>/dev/null | LC_ALL=C sort
    find "$POLLUTION_CHECK" -type f -exec cksum {} + 2>/dev/null | LC_ALL=C sort
  else
    echo "absent"
  fi
}

# A path that already exists is not blamed on any test. The search still
# runs, but it can only catch a test that changes or removes the path.
if [ -e "$POLLUTION_CHECK" ] || [ -L "$POLLUTION_CHECK" ]; then
  echo "⚠️  $POLLUTION_CHECK already exists before any test ran."
  echo "   Tests are judged by whether they change it. If it is a leftover, delete it and rerun"
  echo "   to also catch a test that only creates it."
  echo ""
fi

COUNT=0
# One path per line, read verbatim: an unquoted `for` would split a path with a space and
# glob-expand one with * ? [. The list comes in on fd 3 so `npm test` cannot eat it from stdin.
while IFS= read -r TEST_FILE <&3; do
  [ -n "$TEST_FILE" ] || continue
  COUNT=$((COUNT + 1))

  echo "[$COUNT/$TOTAL] Testing: $TEST_FILE"

  BEFORE=$(snapshot)

  # Run the test
  npm test "$TEST_FILE" > /dev/null 2>&1 || true

  AFTER=$(snapshot)

  # Check if this test created, removed or changed the checked path
  if [ "$BEFORE" != "$AFTER" ]; then
    echo ""
    echo "🎯 FOUND POLLUTER!"
    echo "   Test: $TEST_FILE"
    if [ "${BEFORE%%$'\n'*}" = "absent" ]; then
      echo "   Created: $POLLUTION_CHECK"
    else
      echo "   Changed: $POLLUTION_CHECK"
    fi
    echo ""
    echo "Pollution details:"
    ls -la "$POLLUTION_CHECK" 2>/dev/null || echo "   ($POLLUTION_CHECK no longer exists)"
    echo ""
    echo "To investigate:"
    printf '  npm test %q    # Run just this test\n' "$TEST_FILE"
    printf '  cat %q         # Review test code\n' "$TEST_FILE"
    exit 1
  fi
done 3<<< "$TEST_FILES"

echo ""
echo "✅ No polluter found - all tests clean!"
exit 0
