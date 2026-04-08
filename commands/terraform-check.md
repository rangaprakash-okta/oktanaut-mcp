---
name: terraform-check
description: Check a Terraform resource for API parity and coverage gaps
allowed-tools: mcp__oktanaut__session_start, mcp__oktanaut__check_parity, mcp__oktanaut__search, mcp__oktanaut__traverse
---

Ask the user for the Terraform resource or field name (e.g. okta_app_oauth, refresh_token_rotation, okta_group_rule).

Then execute this tool chain:

1. Call session_start()  - verify index is connected and fresh.
2. Call check_parity(resource)  - primary source for what the API supports vs what Terraform exposes.
3. If check_parity returns PARITY_GAP edges, call search(gap_field) to find whether the gap is covered by a direct API endpoint or SDK method.
4. Use traverse(node_id, { relationship: "PARITY_GAP", direction: "out" }) only when you need the full list of gap relationships.

Apply the enforcer before responding:
- Every gap must be cited from check_parity output.
- UNKNOWN if check_parity returns 0 results  - do not infer from training knowledge.

Present:
[1] Fields the resource supports (CONFIRMED from tool output)
[2] Fields the API supports but Terraform does not (PARITY_GAP)
[3] For each gap: whether a workaround exists via direct API/SDK (with node citation)
[4] DEPRECATED fields to avoid
