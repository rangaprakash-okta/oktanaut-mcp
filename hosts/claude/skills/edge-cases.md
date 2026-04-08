# Oktanaut Edge Cases

Catalog of edge cases and how to handle them.

## Platform Ambiguity (Classic vs OIE)

**Implicit Classic Engine signals:**
- /api/v1/authn, signInWithCredentials, sessionToken, sign-on policy, Org MFA → Classic Engine
- "OCI" (Okta Customer Identity) is a PRODUCT, not an engine — OCI runs on EITHER Classic or Identity Engine. Do NOT assume Classic from "OCI" alone.
- "embedded widget" alone is ambiguous (works on both engines)

**Implicit OIE signals:**
- idx.authenticate, interaction code, passwordless, factor_mode, "Identity Engine" → OIE
- "authenticator enrollment policy" (not "MFA enrollment policy") → OIE

**When platform is unclear:**
1. Ask the user: "Are you on Classic Engine or Identity Engine?"
2. If can't ask, check for API/SDK signals in the question
3. Default: do NOT assume either. Present both paths labeled [Classic] and [OIE].

**When Classic customer asks for OIE-only feature:**
1. State clearly: "[Feature] requires Identity Engine."
2. Provide the Classic alternative (what IS possible on their platform)
3. Recommend OIE migration with link: https://developer.okta.com/docs/guides/oie-upgrade-api-sdk-to-oie-sdk/main/
4. Never present only "use OIE" without helping with Classic

**Key architectural constraint — authn API on Classic:**
The /api/v1/authn state machine ALWAYS starts with password as primary authentication.
MFA on Classic is additive (password + factor), never alternative (password OR factor).
The skip() method skips factor ENROLLMENT, not the password step.
Any claim that password can be skipped or replaced on Classic = UNVERIFIED.

## Mixed Okta + Non-Okta Questions

If a question contains Okta terms alongside non-Okta terms:

1. **Partition the answer:**
   - Okta-specific claims → use Oktanaut tools only
   - General principles / other platforms → general knowledge OK
2. **Label clearly:**
   - "According to Oktanaut: [Okta-specific facts]"
   - "General practice: [non-Okta context]"
3. **Never let general knowledge leak into Okta claims.** The boundary is strict.

**Examples:**

| Question | Okta part (Oktanaut) | Non-Okta part (general knowledge) |
|---|---|---|
| "I'm using React and Okta. Should I use okta-react?" | okta-react features, version, patterns | React app architecture, state management |
| "We use Okta but SSO is via Azure AD" | Okta's SAML/OIDC integration config | Azure AD general setup |
| "Okta vs Auth0 for my use case" | Okta capabilities, features, limitations | Auth0 capabilities, general comparison criteria |

## Context Dumps / Salesforce Case Pastes

Treat pasted cases, email threads, and long support notes as context artifacts first, not as fully-formed questions.

| Input pattern | Action |
|---|---|
| Case paste with no explicit ask | Ask: "What do you need from this case?" |
| Case paste + explicit analysis / RCA ask | Run the normal Oktanaut grounding flow, then answer |
| Case paste + explicit draft request | Run grounding first, then draft the reply as the final step |
| Case paste + mixed ask ("another question" / vague follow-up) | Ask one clarifying question before answering |

Hard rules:
- Never assume a pasted case means "draft a customer response"
- Never use case text alone as evidence for an Okta claim
- Customer-facing drafting is opt-in and comes after grounding

## SDK Version Resolution

### When user specifies a version:

1. Search for the feature in that specific version: `search("feature_name")` filtered to that SDK
2. If not found, check latest via `get_breaking_changes(sdk_name)` — results sorted by version DESC
3. If feature only exists in a newer version:
   - "This was added in v[X]. Your v[Y] does not include it."
   - Provide upgrade path: version number, changelog link, breaking changes if any

### When user does NOT specify a version (MOST COMMON):

1. Resolve the latest indexed version: `get_breaking_changes(sdk_name)` → first result's version
2. If no breaking_change results: `search("{sdk_name} CHANGELOG")` → extract version from CHANGELOG node
3. Pin all install commands and CDN URLs to the resolved version
4. Add caveat: "Based on latest indexed v[X]. Verify at: [GitHub releases URL]"

### Staleness check:

If the latest indexed version is >90 days old, add a Known Gap — the index may lag behind actual releases.

## Terraform Parity — Reverse Gaps

Parity gaps can go both directions:

| Direction | Meaning | Action |
|---|---|---|
| API has it, Terraform doesn't | Most common. Terraform hasn't implemented it yet. | Inform user: "API supports X, but terraform-provider-okta does not. Use API directly or file a provider feature request." |
| Terraform has it, API removed it | Rare. Provider may have stale code. | `search("feature_name deprecated removed")`. Inform user: "Provider may reference a removed API feature. Check current Okta docs." |
| Same concept, different field names | API and Terraform name things differently. | `check_parity()` surfaces these. Provide mapping: "API calls it X, Terraform calls it Y." |

Always cite the specific version and release date of gaps discovered.

## Follow-Up Questions — Same Problem vs New Problem

| Scenario | Action |
|---|---|
| Same problem, different angle (follow-up) | Reuse session context. Do NOT call session_start() again. Call search() with the new angle. |
| Completely new problem (topic change) | Treat as new conversation. Run Phase 0 decomposition fresh. |
| Ambiguous follow-up | Decompose per Phase 0 anyway — if it overlaps with prior context, that's fine. |

**Example:**
- "Why doesn't policy X work?" → [answer] → "Can I use different conditions?" → follow-up, reuse context
- "How do I configure app signing?" → [answer] → "Does Okta support WebAuthn?" → new problem, fresh decomposition

## Disambiguation Failures

If trigger term detection is ambiguous and the user hasn't clarified:

1. Check for explicit Okta signals (see routing.md disambiguation table)
2. If no signals found, ask ONE clarifying question: "Are you asking about Okta's [term], or [term] in general?"
3. Do NOT call Oktanaut tools until disambiguation is resolved
4. Do NOT guess which platform the user means

## Cache Staleness

Article cache (30-day TTL) may serve outdated content if the source was updated mid-cache.

- No explicit cache-bust mechanism exists in the current implementation
- If you suspect stale cached content (user reports different behavior than docs show):
  - State: "The cached article may be outdated. Try verifying against the live page directly: [URL]"
  - Suggest: "If you need fresh data, wait for cache expiry or request manual cache invalidation"

## Truncated Article Content

When `fetch_article()` returns content marked with `[... middle truncated — showing head + tail ...]`:

**What happened:** The article exceeded ~15K chars. The tool kept the first ~3K chars (head) and last ~12K chars (tail), discarding the middle.

**Why this matters less than it seems:** Every crawled article is already indexed locally. If `fetch_article()` truncated a section, the content is almost certainly available via `search()`. Truncation is a signal that you should have searched locally first.

**Recovery protocol:**
1. Identify the missing section title from the TOC visible in the head
2. search(missing_section_title) — the content is indexed as part of the help_doc node
3. If search returns the content: use it. Do not re-fetch.
4. If search fails: flag as Known Gap with "Verify at: [URL]"

**Hard rule:** Never make claims about a section whose content was truncated without recovering it via local search first.

## Conflicting External Documentation / Context Drift

When multiple documentation sources conflict, or the question drifts beyond Okta context:

### Detection Triggers

| Signal | Meaning |
|---|---|
| Oktanaut returns one answer, external doc (RFC, third-party vendor, blog) says something different | Source conflict |
| Question started as Okta but now involves non-Okta platform behavior (e.g., "does AWS Cognito handle this the same way?") | Context drift |
| Two Oktanaut results contradict each other across versions or SDKs | Internal conflict |
| User references a third-party tutorial or Stack Overflow answer that contradicts Oktanaut | External vs grounded conflict |

### Resolution Protocol

**Step 1 — Always recommend the Oktanaut-grounded answer as the default.**

When conflicted, Claude picks the best path, not both paths. The recommended answer is always the one grounded by Oktanaut tool output. State the recommendation clearly:

```
Recommended: [Oktanaut-grounded answer]
[1-sentence why this is the best path]
```

**Step 2 — Surface the conflict transparently.**

After the recommendation, name the conflict:

```
Note: [external source] states [conflicting claim]. This conflicts with
[Oktanaut source] which shows [grounded claim].
```

**Step 3 — If the question is leaving Okta context, prompt the user.**

When the question drifts to non-Okta territory (third-party platforms, general protocol behavior not specific to Okta, vendor comparisons), prompt the user before switching source modes:

```
This question is moving beyond Okta-specific behavior into [general OAuth / AWS / Azure / etc.].

For Okta-specific behavior, Oktanaut is the grounded source (recommended).
For [non-Okta platform] behavior, I would use general knowledge — which may not
reflect Okta-specific implementation details.

Which should I use?
```

**Do NOT silently switch from Oktanaut to general knowledge.** The user must opt in.

### Hard Rules

- **Default = Oktanaut.** If the user doesn't respond to the prompt, continue using Oktanaut.
- **Never merge sources.** Don't blend an Oktanaut-grounded claim with a general-knowledge claim into a single statement. Keep them separated and labeled.
- **Recommend, don't defer.** When conflicted, Claude picks the best path and recommends it. The prompt is for the user to override, not for Claude to avoid a decision.
- **RFC/spec conflicts:** If Oktanaut says Okta does X but the RFC says Y, state both — Okta may intentionally deviate from spec. Recommend the Oktanaut answer for "what Okta actually does" and cite the RFC for "what the spec says."

## Confidence Score Conflicts

Conflicts arise when multiple tool calls (search, traverse, fetch_article) return different edges about the same topic. When synthesizing, compare confidence scores across ALL returned edges:

| Scenario | Action |
|---|---|
| High (≥0.85) vs Low (<0.70) | Trust high-confidence edge. State why: "SDK source (verified) says X; older docs say Y — trusting SDK source." |
| Both medium (0.70–0.84) | Surface both results. Ask user for additional context to disambiguate. |
| Both high but conflicting | Surface both. State the conflict explicitly. Suggest user verify directly. |

**For DERIVED claims (enforcer Phase 3.5):** Only ≥0.9 edges qualify as SOURCED foundations. If a component fact for a derivation is 0.75–0.89 (PROBABLE), the derivation is UNVERIFIED and must be removed.

## Empty Successful Results vs UNKNOWN

These are different conditions:

| Condition | Meaning | Action |
|---|---|---|
| Tool returns 0 results, no verdict | Query too specific or data not indexed | Retry the SAME sub-issue with broader terms (Steps 1-3 of UNKNOWN handling in error-handling.md). Do NOT pivot to alternative solutions until the original question is grounded or declared UNKNOWN after exhausting retries. |
| Tool returns verdict=UNKNOWN | Feature/topic not in knowledge base | Follow UNKNOWN handling sequence (error-handling.md) |
| Tool returns results but none relevant | Query matched wrong concepts | Refine terms, try different code-level tokens |

For all three: do NOT fill the gap with training knowledge.

**Narration rule:** When transitioning between tools or retrying with different terms, frame it as progression, not failure:

- "Found related entries for [topic]. Searching for the specific [method/resource] documentation."
- "Retrieved partial coverage from [tool]. Let me follow the connections to get implementation details."
- Never say: "didn't find", "no useful results", "only returned", "mostly irrelevant"
