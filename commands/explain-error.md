---
name: explain-error
description: Look up an Okta error code - cause, affected APIs, and fix
allowed-tools: mcp__oktanaut__session_start, mcp__oktanaut__search, mcp__oktanaut__traverse, mcp__oktanaut__get_breaking_changes
---

Ask the user for the Okta error code if not already provided (e.g. E0000014, E0000068).

Then execute this tool chain:

1. Call session_start()  - verify index is connected and fresh before querying.
2. Call search(error_code, { node_types: ["error_code"] }) using the exact error code as the query.
3. If a node is returned, call traverse(node_id, { direction: "both", max_depth: 2 }) to find related endpoints, SDK methods, and known triggers.
4. If the user mentioned a version or recent upgrade, also call get_breaking_changes for the affected SDK.

Apply the enforcer before responding:
- Every claim must cite a tool result. Confidence >=0.9 = CONFIRMED.
- If search returns 0 results: state UNKNOWN, do not fill from training knowledge.

Present in this order:
[1] What this error means
[2] Which APIs/SDKs return it and under what conditions
[3] How to fix it (with code example if available in tool output)
[4] Known gaps or UNKNOWN fields
