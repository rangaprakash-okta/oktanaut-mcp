---
name: okta-implementation-review
description: Design review workflow for Okta implementations. Covers deployment model gate (Redirect, Embedded SIW, Embedded SDK, Direct Auth), architectural recommendation, API-level review, and anti-pattern detection. Use when user shares a design doc or asks to review their Okta implementation.
user-invocable: false
---

# Implementation Review

## When to Use
User shares a design doc, Postman collection, API sequence, or asks to review their Okta implementation.

## Phase 0: Deployment Model Gate
Before reviewing APIs, determine which deployment model:
- Redirect (Okta-hosted sign-in)
- Embedded Sign-In Widget
- Embedded SDK (okta-auth-js IDX)
- Direct Auth (raw API calls)

## Phase 1: Architectural Recommendation
Apply Occam's razor  - recommend the simplest model that meets requirements.

## Phase 2: API-Level Review
Verify endpoints, scopes, and token handling against the graph.

## Full Content

`ReadMcpResourceTool(server: "oktanaut", uri: "oktanaut://skill/implementation-review")`
