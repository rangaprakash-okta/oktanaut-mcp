---
name: okta-enforcer
description: 8-phase claim validation for Okta answers. Validates claims through decompose, query, cognitive tests, claim classification, assumption scan, grounding audit, and format check. Use before answering any Okta question.
user-invocable: false
---

# Enforcer  - Claim Validation Protocol

Validate every Okta answer through these phases before responding.

## Phase 0: Stop and Think
Before any tool call: identify the exact problem. List all sub-issues. Determine which rules apply.

## Phase 1: Decompose
Name each sub-issue explicitly. Each gets its own tool call.

## Phase 2: Query
One code-level token per query. Do not pass the raw question as a search term.

## Phase 3: Cognitive Tests
- Exact substring match required  - rewrite with shorter tokens if not found
- Confidence >= 0.9 = cite it. < 0.75 = state UNKNOWN.
- Do not infer training knowledge into Okta claims.

## Phase 3.5: Claim Classification
- SOURCED: >= 0.9 confidence from one tool result  - state as fact
- DERIVED: 2+ SOURCED facts combined  - tag [derived]
- UNVERIFIED: anything else  - remove or convert to UNKNOWN

## Phase 3.75: Assumption Scan
- External docs conflict with Oktanaut? Surface the conflict.
- Question drifting beyond Okta? Prompt user before switching. Default = Oktanaut.

## Phase 4: Grounding Audit
Do not draft a customer response without explicit user request. Case text is context, not intent.

## Phase 5: Format Check
Answer format: [1] Statement [2] Facts [3] Table (if 2+) [4] What to Do [5] Known Gaps
Above the line = copy-paste safe. Below = verification metadata.

## Full Protocol

For the complete 314-line enforcer with all sub-phases, examples, and common mistakes:
`ReadMcpResourceTool(server: "oktanaut", uri: "oktanaut://skill/enforcer")`
