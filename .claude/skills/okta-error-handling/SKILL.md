---
name: okta-error-handling
description: Tool error and UNKNOWN verdict recovery for Oktanaut. Covers server connection verification, partial vs full failures, and UNKNOWN result escalation. Use when tool errors or UNKNOWN verdicts occur.
user-invocable: false
---

# Error Handling

## Server Connection
Always call `session_start()` before reading skill resources. If it fails, report to user and suggest restart.

## UNKNOWN Recovery Sequence
1. Broaden the query  - shorter tokens, fewer filters
2. Traverse parent nodes  - walk up the graph
3. Fetch article  - try web content
4. Terminal UNKNOWN  - state what is unknown and where to verify

## Full Content

`ReadMcpResourceTool(server: "oktanaut", uri: "oktanaut://skill/error-handling")`
