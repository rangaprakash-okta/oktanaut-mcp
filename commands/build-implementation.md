---
name: build-implementation
description: Step-by-step guide to implement an Okta feature from scratch
allowed-tools: mcp__oktanaut__session_start, mcp__oktanaut__search, mcp__oktanaut__traverse, mcp__oktanaut__check_parity, mcp__oktanaut__fetch_article
---

Ask the user for: the feature to build (e.g. "refresh token rotation", "SAML SSO", "MFA enrollment"), their target language/framework, and whether they are on OIE or Classic.

Then execute this tool chain:

1. Call session_start()  - verify index is connected and fresh.
2. Call search(feature_name) to find the auth pattern, primary docs, and SDK methods.
3. MANDATORY: Call search("{feature_name} admin console", { node_types: ["help_doc"] }) to check whether any Admin Console pre-configuration is required before code works.
4. Use traverse(node_id, { direction: "both", max_depth: 2 }) only where connected endpoint, SDK, sample, or platform evidence is needed.
5. If the feature involves Terraform, call check_parity(resource).
6. Only call fetch_article(url) as a LAST RESORT if search + traverse return UNKNOWN on a specific sub-issue AND a specific URL is known.

Apply the enforcer before responding:
- Admin Console pre-reqs must be stated first  - missing this causes silent runtime failures.
- Every step must cite tool output. UNKNOWN = state it, do not fill from training.

Present in this order:
[1] Admin Console pre-configuration required (if any)
[2] Step-by-step implementation guide with code examples from tool output
[3] SDK method signatures and endpoint details (cited)
[4] Known gaps or UNKNOWN fields
[5] "Want to know why I suggested this? Ask me to cite my reasons."
