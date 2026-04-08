---
name: okta-investigation
description: Evidence-first investigation principles for Okta questions. Ensures no recommendations without evidence, traces auth chains, and applies hypothesis discipline. Use before every Okta answer.
user-invocable: false
---

# Investigation  - Evidence-First Principles

## Iron Law
No recommendations without evidence first. Okta does not always match spec  - verify before asserting.

## Evidence Gathering
1. Customer input  - what did they report?
2. Platform context  - OIE or Classic?
3. Expected behavior  - what should happen per docs?
4. Actual behavior  - what did happen?
5. Delta  - what's the gap?
6. Root cause  - why does the gap exist?

## Hypothesis Discipline
- Form hypotheses, then test each with tool calls
- 3-strike rule: if 3 queries return UNKNOWN, escalate rather than speculate

## Auth Chain Tracing
Trace the full auth chain: client config -> authorize request -> token exchange -> token storage -> session management.

## Full Content

`ReadMcpResourceTool(server: "oktanaut", uri: "oktanaut://skill/investigation")`
