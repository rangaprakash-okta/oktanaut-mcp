---
name: okta-debug-mode
description: 6-phase debugging workflow for Okta errors, behavior mismatches, and regressions. Covers session health check, breaking change lookup, search-first evidence, parity check, and web article fallback.
user-invocable: false
---

# Debug Mode

## When to Use
Error reports, behavior mismatches, regressions.

## Phases
0. Name all sub-issues first
1. Session health check
2. Breaking changes lookup (if version change mentioned)
3. Search-first evidence gathering
4. Parity check (if Terraform involved)
5. Compile answer
6. Web articles (if UNKNOWN remains)

## Full Content

`ReadMcpResourceTool(server: "oktanaut", uri: "oktanaut://skill/debug-mode")`
