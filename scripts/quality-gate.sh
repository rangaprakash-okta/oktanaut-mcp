#!/usr/bin/env bash
# Oktanaut Quality Gate — runs before merge/push.
# Exits non-zero if any check fails.
set -uo pipefail

SRC="src"
EXEMPT_CONSOLE_LOG="cli.ts|setup.ts|status.ts|ui.ts|analytics.ts"
FAILURES=0

fail() { echo "FAIL: $1"; FAILURES=$((FAILURES + 1)); }

# 0. No process artifacts tracked (commit the product, not the process)
TRACKED_IGNORED=$(git ls-files --cached -i --exclude-standard 2>/dev/null || true)
if [ -n "$TRACKED_IGNORED" ]; then
  fail "Files tracked but gitignored — untrack with: git rm --cached <file>"
  echo "$TRACKED_IGNORED" | head -5
fi

BLOCKED_FILES=$(git ls-tree -r --name-only HEAD | grep -iE '(REVIEW_REPORT|AUDIT-REPORT|CODE_REVIEW\.md|chalk-preview|threat-model|docs/security/|docs/local/)' | grep -v 'tests/fixtures/' || true)
if [ -n "$BLOCKED_FILES" ]; then
  fail "Process artifacts in tree: $BLOCKED_FILES"
fi

# 1. No console.log in server paths (stdout = MCP protocol)
CONSOLE_HITS=$(grep -rn 'console\.log' "$SRC" --include='*.ts' | grep -vE "$EXEMPT_CONSOLE_LOG" | grep -v '// console.log' || true)
if [ -n "$CONSOLE_HITS" ]; then
  fail "console.log found in server paths (stdout corrupts MCP transport)"
  echo "$CONSOLE_HITS" | head -5
fi

# 2. No inline errorMessage pattern (use errorMessage() from config.ts)
INLINE_COUNT=$(grep -rc 'err instanceof Error ? err\.message : String(err)' "$SRC" --include='*.ts' | grep -v ':0$' | grep -vE 'config\.ts|errors\.ts|tool-call-metadata\.ts' | wc -l | tr -d ' ')
if [ "$INLINE_COUNT" -gt 0 ]; then
  fail "Found $INLINE_COUNT file(s) with inline error extraction — use errorMessage() from config.ts"
  grep -rn 'err instanceof Error ? err\.message : String(err)' "$SRC" --include='*.ts' | grep -vE 'config\.ts|errors\.ts|tool-call-metadata\.ts' | head -5
fi

# 3. No hardcoded confidence thresholds outside config.ts
HARDCODED=$(grep -rn '>= 0\.9\b\|>= 0\.75\b' "$SRC" --include='*.ts' | grep -v 'config.ts' | grep -v '\.test\.' | grep -vE ' \* |//|/\*' || true)
if [ -n "$HARDCODED" ]; then
  fail "Found hardcoded confidence threshold(s) — use CONFIDENCE_* constants from config.ts"
  echo "$HARDCODED" | head -5
fi

# 4. Tests pass
echo "Running bun test..."
TEST_OUTPUT=$(bun test 2>&1)
TEST_EXIT=$?
echo "$TEST_OUTPUT" | tail -3
if [ "$TEST_EXIT" -ne 0 ]; then
  fail "Tests did not pass"
fi

echo ""
if [ "$FAILURES" -gt 0 ]; then
  echo "Quality gate: $FAILURES check(s) FAILED"
  exit 1
else
  echo "Quality gate: ALL CHECKS PASSED"
  exit 0
fi
