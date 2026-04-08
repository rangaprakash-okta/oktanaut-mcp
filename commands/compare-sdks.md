---
name: compare-sdks
description: Compare how two Okta SDKs implement the same feature
allowed-tools: mcp__oktanaut__session_start, mcp__oktanaut__search, mcp__oktanaut__traverse
---

Ask the user for: the feature to compare, the two SDK names (e.g. okta-sdk-golang, okta-sdk-java), and an optional language/framework context.

Then execute this tool chain:

1. Call session_start()  - verify index is connected and fresh.
2. Call search(feature_token, { language: sdk1 }) to find methods in the first SDK.
3. Call search(feature_token, { language: sdk2 }) to find methods in the second SDK.
4. For each SDK, call traverse(node_id, { direction: "both", max_depth: 2 }) only when you need connected endpoint, sample, or relationship evidence.

Apply the enforcer before responding:
- Each SDK's method must be cited from its own tool result.
- UNKNOWN if a feature is absent in one SDK  - do not infer equivalence.

Present:
[1] Side-by-side method names and signatures
[2] Behavioral differences (different defaults, error surfaces, etc.)
[3] Which SDK to prefer and why (based only on indexed evidence)
[4] Any parity gaps or UNKNOWN fields
