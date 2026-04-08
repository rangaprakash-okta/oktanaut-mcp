#!/usr/bin/env bash
# PreCompact hook — preserves the critical Oktanaut routing table and answer
# contract in the context window before compaction discards them.
#
# Without this, a long Okta debugging session that triggers context compaction
# loses the routing rules and the model may start answering from training data.
#
# Input:  (stdin not used for PreCompact)
# Output: {"systemMessage":"..."} with compact routing + enforcer summary
set -euo pipefail

cat <<'HOOK_EOF'
{"systemMessage": "OKTANAUT CRITICAL CONTEXT (preserved through compaction): MCP server=oktanaut, tools=session_start/search/traverse/check_parity/fetch_article/get_breaking_changes. AFTER session_start(), read oktanaut://okta-answer-contract as the canonical Okta answer contract. ROUTING (first match): 1=error->search+get_breaking_changes, 2=terraform->check_parity, 3=review->search+traverse, 4=build->search+traverse+fetch_article(LAST_RESORT), 5=lookup->search, 6=unknown->search+fetch_article. ANSWER CONTRACT: no Okta claim without tool citation, no training-knowledge Okta facts, UNKNOWN=state it never fill it, include What to Do, keep metadata below ---. CONFIDENCE: >=0.9=CONFIRMED 0.75-0.89=PROBABLE <0.75=UNDOCUMENTED 0=UNKNOWN. fetch_article PROHIBITED for priorities 1,2,3,5."}
HOOK_EOF
