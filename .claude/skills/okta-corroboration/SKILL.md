---
name: okta-corroboration
description: Confidence-to-assertion mapping for Okta claims. Determines when to assert facts vs state as likely vs mark UNKNOWN. Use before making any Okta claim.
user-invocable: false
---

# Corroboration  - Confidence Mapping

## Core Contract
Assert only what the graph edge supports.

| Confidence | Verdict | Assertion Style |
|-----------|---------|-----------------|
| >= 0.9 | CONFIRMED | State as fact |
| 0.75-0.89 | PROBABLE | State as "likely"  - cannot be foundation for further inferences |
| < 0.75 | UNDOCUMENTED | Warn explicitly |
| No result | UNKNOWN | Say UNKNOWN, do not fill from training data |

## Inference Rules
- Combine 2+ SOURCED facts, one level of deduction max, tag as [derived]
- Training knowledge for Okta specifics is forbidden
- Surface PARITY_GAP, UNDOCUMENTED, and DEPRECATED edges to the user

## Full Content

`ReadMcpResourceTool(server: "oktanaut", uri: "oktanaut://skill/corroboration")`
