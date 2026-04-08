#!/usr/bin/env bash
# UserPromptSubmit hook — auto-injects Okta routing context when the user's prompt
# contains Okta-related terms. Two-grep approach: no subprocess overhead per prompt.
#
# Input:  JSON via stdin with at least { "user_prompt": "..." }
# Output: {"systemMessage":"..."} if Okta trigger found, or {} (empty = no-op)
#
# Why two greps instead of python3:
#   Extracting user_prompt then matching avoids false positives on JSON fields
#   (e.g. cwd=/Desktop/oktanaut). The first grep scopes to the user_prompt value;
#   the second applies the full Okta trigger regex. No subprocess startup cost.
set -euo pipefail

INPUT=$(cat)

# Extract just the "user_prompt": "VALUE" fragment, then check for trigger terms.
# [^"]* stops at the closing quote — sufficient since trigger terms don't use escapes.
if printf '%s' "$INPUT" \
  | grep -oiE '"user_prompt"[[:space:]]*:[[:space:]]*"[^"]*"' \
  | grep -qiE 'okta[^u"]|E000[0-9]{4}|terraform.provider.okta|okta_[a-z]|SSWS|identity engine|workforce identity|okta-sdk|okta-auth'
then
  MSG="OKTANAUT ACTIVE: Call session_start() first to verify index health. "
  MSG+="Then read oktanaut://okta-answer-contract as the single mandatory Okta answer contract "
  MSG+="(covers investigation, corroboration, enforcer, and presentation). "
  MSG+="Route by question shape (first match wins): "
  MSG+="error→search+get_breaking_changes | terraform→check_parity | build/review→search+traverse | unknown→search. "
  MSG+="Answer contract: every Okta claim must cite tool output, include What to Do, and keep metadata below ---. "
  MSG+="Confidence: >=0.9=CONFIRMED 0.75-0.89=PROBABLE <0.75=UNDOCUMENTED 0=UNKNOWN(never fill from training)."
  printf '{"systemMessage": "%s"}\n' "$MSG"
else
  echo '{}'
fi
