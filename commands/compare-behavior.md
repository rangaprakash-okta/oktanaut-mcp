---
name: compare-behavior
description: Compare OIE vs Classic Engine behavior for a feature side-by-side
allowed-tools: mcp__oktanaut__session_start, mcp__oktanaut__search, mcp__oktanaut__traverse
---

Ask the user for the feature to compare across OIE and Classic Engine (e.g. "MFA enrollment", "session management", "password recovery", "sign-on policies").

Then execute this tool chain:

1. Call session_start()  - verify index is connected and fresh.
2. Call search(feature_token, { platform: "oie" }) for OIE behavior.
3. Call search(feature_token, { platform: "classic" }) for Classic behavior.
4. Use traverse(node_id, { relationship: "ONLY_WORKS_IN", direction: "out" }) to surface platform-exclusive features.
5. Use traverse(node_id, { relationship: "INCOMPATIBLE_WITH", direction: "both" }) to surface known incompatibilities.

Apply the enforcer before responding:
- Only state platform differences that are cited from tool output.
- Do not infer Classic/OIE differences from training knowledge  - UNKNOWN if not indexed.

Present:
[1] Behavior on both platforms (what's the same)
[2] OIE-only features (ONLY_WORKS_IN edges)
[3] Classic-only features (ONLY_WORKS_IN edges for Classic)
[4] Known incompatibilities (INCOMPATIBLE_WITH edges)
[5] Migration notes if relevant (e.g. DEPRECATED edges on Classic side)
[6] UNKNOWN fields where no platform-specific evidence exists
