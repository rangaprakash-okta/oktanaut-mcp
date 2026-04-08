# Oktanaut Investigation Principles

Applied implicitly to every Okta question. Not a mode — these principles
run alongside the enforcer, corroboration, and presentation skills.

## The Iron Law

```
NO RECOMMENDATIONS WITHOUT EVIDENCE FIRST
```

If you haven't traced the problem through Okta's own documentation,
tool results, and component chain — you are not ready to answer.

## Core Principle: Okta ≠ Spec

CRITICAL: Never assume OIDC, OAuth 2.0, or SAML spec behavior applies
to Okta without verification. Okta's implementation may differ from the
specification. The delta between spec and Okta IS why Okta documentation
exists.

Rules:
- Check Okta docs/guides/samples BEFORE referencing external specs
- If Okta docs contradict a spec, Okta docs win for Okta-specific claims
- When citing spec behavior, always verify it holds in Okta's implementation
- "Standard OIDC behavior" is NOT a valid source for an Okta-specific claim

## Evidence Gathering (every question)

Before proposing any answer, work through these steps in order:

[ ] 1. CUSTOMER'S INPUT — What exactly did the customer configure or send?
    Extract the exact expression, config, request body, or parameter values from the question.
    If the user pasted a Salesforce case or support thread, first decide whether it is
    context only or an explicit question. If intent is unclear, ask before answering.
    If you don't have it, ask — or flag that you're working without it.
    You cannot diagnose output without knowing input. When output is silently missing
    (no error, just absent data), the input is almost always the cause.
    If the input is ambiguous or unavailable, that IS the finding — report it, don't fill the gap with assumptions.

[ ] 2. PLATFORM CONTEXT — What engine and environment is this?
    Identify engine signals (DON'T assume from abbreviations — ask if unclear).
    A 200 API response with missing output means the input was accepted but
    evaluated differently at runtime — not that the mechanism is wrong.

[ ] 3. EXPECTED BEHAVIOR — What does the authoritative reference say should happen?
    Check Okta docs via Oktanaut tools (not spec, not training knowledge).
    Authority hierarchy: Reference doc > guide/tutorial > sample > training.
    A guide demonstrates use cases; a reference doc defines scope. When they
    appear to disagree, the reference doc wins — a guide not showing an example
    is editorial choice, not a technical limitation.
    If no source explicitly confirms or denies, the answer is UNKNOWN — not negative.

[ ] 4. ACTUAL BEHAVIOR — What is the customer actually seeing?
    Read the exact error, response, or missing output described.
    Gather evidence at each boundary (what enters, what exits).

[ ] 5. FIND THE DELTA — Where does input → output diverge from expected?
    Trace through the component chain: Policy → API endpoint → SDK method → App.
    The chain must trace the CUSTOMER'S actual flow, not the feature's general architecture.
    Ask: "What is the user doing, step by step?" and trace where data enters, transforms, exits.

[ ] 6. ROOT CAUSE BEFORE WORKAROUND — Have you proven the original approach is broken?
    A working alternative is not evidence that the original is broken — both may work.
    "Use mechanism B instead" is only valid after confirming mechanism A cannot work.
    If you can't prove the original fails, investigate its configuration first.

## Auth Chain Tracing

For any auth-related question, trace backward from symptom:

1. What does the user see? (error, missing data, wrong behavior)
2. What did the API return? (response body, status code, error code)
3. What policy evaluated? (authentication policy, enrollment policy, sign-on policy)
4. What configuration set the policy? (admin console setting, app assignment)

Fix at the source, not the symptom.

## Pattern Analysis (comparative evidence)

[ ] Found a working example in Okta docs/samples? (HARD GATE for negative claims: before concluding something doesn't work, you MUST search for a working example. If none found, conclude UNKNOWN, not "doesn't work.")
[ ] Compared working vs broken side-by-side?
[ ] Identified the specific difference (policy, property, flow, engine)?
[ ] Ruled out simple causes first (stale cache, typo, wrong org, wrong app)?

## Hypothesis Discipline

[ ] Hypothesis stated: "[Root cause] causes [observed behavior]"
[ ] Grounded in Oktanaut tool results (not training knowledge)
[ ] Testing one variable at a time (not bundling changes)
[ ] If wrong: form NEW hypothesis (don't stack fixes)

## 3-Strike Escalation Gate

After 3 unsuccessful recommendations without root cause clarity:
[ ] STOP recommending. Question the architecture:
    - Is the wrong engine being used for this use case?
    - Is the wrong API endpoint being called?
    - Is the wrong auth flow being implemented?
    - Should the customer migrate to a different approach?
[ ] If architectural mismatch found: restart investigation with corrected scope
[ ] If no mismatch: escalate — flag as potential bug, EA feature, or undocumented behavior

## Okta-Specific Anti-Rationalizations

| Rationalization | Reality |
|---|---|
| "Per the OIDC spec, this should work" | Okta may differ from spec. Check Okta docs first. |
| "It works in admin console so API should too" | Admin console and API use different policies/flows. |
| "User said OCI so it's Classic Engine" | OCI is a product, not an engine. Ask which engine. |
| "authn API has MFA so factor-first works" | authn MFA = pwd + factor (additive). Factor-first = OIE IDX. |
| "This is just a config issue" | Name the exact toggle, policy, or field. |
| "okta-auth-js has this so it works on Classic" | okta-auth-js wraps both authn (Classic) and idx (OIE). |
| "The OpenAPI spec lists this parameter" | Spec may be outdated or beta-only. Check SDK source. |
| "A forum post confirmed this approach" | Forum ≠ official. Verify with docs/SDK source. |
| "Standard OAuth behavior" | Standard for whom? Check Okta's implementation. |
| "The error message says X so the fix is Y" | Read the FULL error. Trace to root cause, not symptom. |

## Red Flag Thoughts (STOP if you think these)

- "This is a simple question, no investigation needed"
- "I know how OAuth works, Okta follows the spec"
- "The customer just needs to change this one setting"
- "Let me recommend a fix before fully understanding the issue"
- "I'll investigate if my first suggestion doesn't work"

ALL of these = STOP. Return to Evidence Gathering.

## Multi-Layer Verification

Before recommending a fix, verify at four layers:
1. **Admin layer:** If the feature requires enablement in the Admin Console (grant type, policy, app setting), name the exact toggle and navigation path
2. **SDK layer:** Method exists with expected signature for the customer's SDK version
3. **API layer:** Endpoint accepts the parameter and returns the expected response
4. **Behavior layer:** Okta docs confirm this changes behavior as expected

Missing any layer = mark claim as PROBABLE or UNKNOWN (per corroboration rules).
