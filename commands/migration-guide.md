---
name: migration-guide
description: Breaking changes and migration steps for an Okta SDK version upgrade
allowed-tools: mcp__oktanaut__session_start, mcp__oktanaut__get_breaking_changes, mcp__oktanaut__search, mcp__oktanaut__traverse
---

Ask the user for: the SDK name (e.g. okta-auth-js, okta-sdk-java) and optionally the version they are upgrading from.

Then execute this tool chain:

1. Call session_start()  - verify index is connected and fresh.
2. Call get_breaking_changes(sdk, from_version)  - lists all BREAKS and REPLACED_BY edges with migration notes.
3. For each breaking change that has a replacement node_id, call search(replacement_method) to get the current implementation details.
4. Use traverse() only if you need connected endpoint or sample evidence for a specific breaking change.

Apply the enforcer before responding:
- Every breaking change must be cited from get_breaking_changes output.
- Do not add breaking changes from training knowledge  - UNKNOWN if not in tool output.

Present for each breaking change:
[1] What was removed or changed
[2] The replacement (with code snippet from tool output if available)
[3] Migration steps in order
[4] Any UNKNOWN gaps where the index has no migration note
