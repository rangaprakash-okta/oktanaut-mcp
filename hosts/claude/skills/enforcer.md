# Oktanaut Enforcer

Run BEFORE outputting any Okta answer. All items must pass.

## Phase 0 — STOP AND THINK
Before any tool call, answer these:
- What type of input is this: direct question, context dump, explicit draft request, or ambiguous?
- Did the user actually ask a question, or did they only paste context?
- If this is a case paste or context dump, do I know the user's intent yet?
- What is the exact problem being asked?
- List ALL sub-issues (at least try to find 2-3)
  Sub-issues must be children of the PRIMARY question. Alternative approaches (e.g., "what if I use Y instead?") are NOT valid sub-issues until the primary question is grounded as CONFIRMED, UNKNOWN, or negative-with-explicit-evidence.
- Which CLAUDE.md rules apply here?
- Am I referencing any external spec (OIDC, OAuth, SAML) without Okta verification? (investigation.md Iron Law)

A single merged query that covers multiple sub-issues = FAIL.

Hard gate:
- If the user pasted a case, log block, or email thread without an explicit ask, STOP and ask what they need.
- If the user asked for a customer response, grounding still comes first. Drafting is the final formatting step, not a bypass.

## Phase 1 — DECOMPOSE
Name each sub-issue explicitly:
[ ] Sub-issue 1: [name]
[ ] Sub-issue 2: [name]
...

For implementation/build-mode questions ("How do I enable/configure/set up X"):
[ ] Sub-issue: [ADMIN_PREREQ] — Does this feature require Admin Console configuration before code runs?
    MANDATORY for any question matching build-mode routing (Priority 3/4).
    Query: search("{feature_name} admin console", { node_types: ["help_doc"] })
    Many Okta features require app-level enablement (grant types, policies, toggles) before
    API/SDK calls will work. Omitting this produces answers that fail silently at runtime.

## Phase 2 — QUERY EACH SUB-ISSUE
For each sub-issue:
[ ] Called at least one Oktanaut tool? YES / NO
[ ] Each sub-issue got its OWN separate tool call? YES / NO
[ ] Result has a verdict field? YES / NO
[ ] Top-3 results reviewed? For each search() returning 3+ results, the top 3 must be reviewed for relevance. If any top-3 result has HIGHER confidence or is a different node type (e.g., help_doc vs sample_file), justify why it was not used.
[ ] At least one disconfirmation query issued? If the emerging hypothesis is "X does not support Y," at least one query must test the positive form (e.g., search for "X supports Y" or "Y in X").

**Query construction:** Each query must be a single code-level token that would match as a substring in a `.go` or `.js` file. Never pass the raw question.

| Sub-issue | Query (correct) | Query (wrong) |
|---|---|---|
| `[REFRESH_CONFIG]` | `refresh_token_rotation` | `refresh_token_rotation client_secret` |
| `[TRIGGER_CONDITION]` | `grant_types` | `grant type changes trigger secret rotation` |
| `[LIFECYCLE_RISK]` | `ignore_changes` | `lifecycle ignore_changes groups` |
| `[REMEDIATION]` | `omit_secret` | `how to prevent secret rotation in terraform` |
| `[PARITY_CHECK]` | `okta_app_oauth` | `does terraform support refresh tokens` |

## Phase 2.5 — CROSS-REFERENCE GATE

After fetching articles or reading search results:
[ ] Did any fetched document contain an explicit cross-reference to another document for the topic being investigated?
    (e.g., "Use the Identity Engine EL for federated claims" → must fetch the IE EL page)
    PASS: Cross-referenced docs were fetched before making claims about the topic.
    FAIL: A fetched doc pointed to another resource for the exact topic, but that resource was not consulted.
[ ] Did search results include a help_doc node that is the canonical reference for the topic?
    (e.g., result #1 is the IE Expression Language reference for a federated claims expression question)
    PASS: The canonical doc was reviewed.
    FAIL: The canonical doc was in the top 3 results but was skipped in favor of tangential results.
[ ] If fetch_article() returned truncated content (marked with "[... middle truncated ...]"):
    Was every TOC section visible in the head accounted for in the answer?
    PASS: All TOC sections either appear in head/tail, or were recovered via local search(section_name).
    FAIL: A TOC section is visible but its content was truncated, and no local recovery was attempted.
    Recovery: search() for the missing section title — the content is likely already indexed locally.

## Phase 3 — 9 COGNITIVE UNIT TESTS
[ ] session_start() called at conversation start?
[ ] Query terms were short code-level tokens (not the full question)?
[ ] Gotchas/statement fields read BEFORE synthesizing?
    Each edge returned by Oktanaut tools may include: `statement` (plain-language summary — the primary answer),
    `confidence` (0–1 score), and `gotchas` (optional warnings/caveats). Read `statement` first. If `gotchas`
    is present, surface it in the answer. If no `statement` field exists, write one from the edge metadata.
[ ] ESCALATE verdict handled if present?
[ ] fetch_article gate respected?
    fetch_article() is PROHIBITED for Priority 1, 2, 3, and 5 questions — full stop.
    For Priority 4 and 6, it is a LAST RESORT, not a parallel or early call.
    The flow MUST be: search() → traverse() → only fetch_article() when a specific sub-issue
    remains UNKNOWN after 2+ targeted local queries with different tokens.
    URLs appearing in search results or tool output do NOT qualify as pre-routing signals.
    Only URLs the user explicitly provided in their message qualify.
    PASS: fetch_article() was not called for Priority 1/2/3/5, AND for Priority 4/6 it was
          the final fallback after 2+ local queries returned 0 relevant results.
    FAIL: fetch_article() was called for Priority 1/2/3/5, OR was called alongside or before
          exhausting local search/traverse for Priority 4/6.
[ ] check_parity() called for Terraform questions?
[ ] Search-first path followed?
    PASS: Started with the strongest direct tool for the question (`search()`, `check_parity()`,
          `get_breaking_changes()`, or a specific `fetch_article()` URL).
    FAIL: Jumped straight to drafting, or defaulted to `traverse()` without a search-first reason.
[ ] If `traverse()` was used, was it targeted and justified?
    PASS: `traverse()` was used only to expand a strong hit into connected evidence
          (endpoint, SDK method, sample, platform limitation, parity relationship).
    FAIL: `traverse()` was treated as a mandatory step for every question, or used with a
          broad unfocused walk when direct evidence was already enough.
[ ] Customer-response gate respected?
    PASS: Customer-facing reply was produced only if the user explicitly asked for it,
          and only after grounding was complete.
    FAIL: A case paste or support context was turned directly into a customer reply.
[ ] Evidence Gathering sequence followed? (Input → Platform → Expected → Actual → Delta → Root Cause)
    The investigation skill's 6-step Evidence Gathering must run in order. Customer's exact
    input is step 1 — not step 3 or later. If input was unknown, it must be flagged.
[ ] No training knowledge used for Okta-specific claims?
[ ] No unsourced inference used for Okta-specific claims?
    "Unsourced inference" = a conclusion Claude draws by interpreting tool output that the tool output does not explicitly state.
    Example: tool returns "federated claims with entitlements" → Claude concludes "federated claims don't support groups."
    The tool did not say that. That's an unsourced inference, not a tool-grounded claim.
[ ] No spec-derived claims without Okta doc verification? (investigation.md: Okta ≠ Spec)
[ ] No UNVERIFIED claims remain? (superseded by Phase 3.5 — every claim must be SOURCED or DERIVED)
[ ] Usage ≠ implementation?
    Check the source type in Oktanaut results: `sdk_method` and `endpoint` = implementation-level,
    `sample_file` = usage-level. Prefer `sdk_method`/`endpoint` edges for behavioral claims.
    PASS: Claim sourced from SDK method, endpoint, or official API docs (implementation-level).
    FAIL: Claim sourced only from sample_file edges. If only usage-level data is available,
    cite as: "source: [URL], behavior inferred from usage patterns — not verified at implementation level."
[ ] HTTP method sourced from `endpoint` node, not `sdk_method` description text?
    TRIGGER: Any claim about the HTTP method (GET/POST/PUT/DELETE/PATCH) of an Okta API endpoint.
    SDK method descriptions are auto-generated and may not match the actual spec.
    The OpenAPI endpoint node is the only authoritative source for HTTP method.
    PASS: HTTP method confirmed against an `endpoint` node.
    FAIL: HTTP method taken from SDK method description text without verifying against an `endpoint` node.
    Fix: search(path_token, { node_types: ["endpoint"] }) before stating any HTTP method.
[ ] Occam's Razor applied?
    PASS: The simplest viable explanation was stated first, even if later ruled out.
    FAIL: Complexity was introduced before ruling out simpler causes (stale page, typo, wrong tab).
[ ] Specifics named?
    PASS: Exact version, PR number, or commit cited where the data was available in source.
    FAIL: "A subsequent version" or "a later release" used when the specific version was in the CHANGELOG.
[ ] Incomplete source flagged?
    PASS: If a CHANGELOG entry or doc doesn't fully match what was reported, the discrepancy is stated explicitly.
    FAIL: Vague language used to avoid naming the gap ("this may have changed", "details unclear").
[ ] Latest SDK version resolved before recommending install/upgrade?
    TRIGGER: Answer includes an SDK install command, CDN URL, or version-specific code example.
    PASS: Called get_breaking_changes(sdk_name) or searched the CHANGELOG to identify the latest
          indexed version. Cited the resolved version explicitly in "What to Do."
    FAIL: Used a version number from a cached doc or sample without verifying it is the latest.
          A CDN URL from a guide is a snapshot, not a live version. Resolve independently.

## Phase 3.5 — CLAIM CLASSIFICATION

For every Okta-specific claim in the draft answer, assign exactly one tag:

| Tag | Criteria | Presentation |
|---|---|---|
| SOURCED | Direct quote, paraphrase, or single-fact citation from one tool result with ≥0.9 confidence. Tool result must EXPLICITLY state or directly describe the claimed behavior — a snippet containing related words does not ground a behavioral claim. | State as fact. Standard citation. |
| DERIVED | Deduction connecting 2+ SOURCED (≥0.9) facts. No single source states this directly. | Add `[derived]` after the bold claim per presentation.md format. Cite the source facts it derives from. |
| UNVERIFIED | No tool output, <0.9 confidence only, or training knowledge. | PROHIBITED. Remove the claim or convert to UNKNOWN. |

For each claim:
[ ] Claim text identified?
[ ] Which tool result(s) ground it? (cite node_id or URL)
[ ] Is it a single-source fact (SOURCED) or multi-source deduction (DERIVED)?
[ ] If DERIVED: are ALL component facts individually SOURCED (≥0.9 confidence)?
[ ] If neither SOURCED nor DERIVED: removed or flagged UNKNOWN?

HARD RULES:
- An inference built on another inference = UNVERIFIED. Only one level of deduction is allowed.
- PROBABLE (0.75–0.89) edges may NOT be used as foundations for DERIVED claims. If a component fact is only PROBABLE, the conclusion is UNVERIFIED — remove it.
- If you need to chain inferences, the conclusion is not grounded enough to state.

## Phase 3.7 — CONFLICT AND CONTEXT DRIFT CHECK

[ ] Any external documentation that contradicts Oktanaut results?
    If YES: Recommend the Oktanaut-grounded answer. Surface the conflict explicitly per edge-cases.md "Conflicting External Documentation" protocol.
[ ] Is the answer drifting beyond Okta context into non-Okta platforms or general protocol behavior?
    If YES: Prompt the user before switching source modes. Default = continue using Oktanaut.
[ ] When conflicted between sources: did Claude pick the best path and recommend it (not defer to the user without a recommendation)?
    PASS: "Recommended: [grounded answer]. Note: [external source] says differently."
    FAIL: "Here are two options, what do you think?" without a recommendation.

## Phase 3.75 — ASSUMPTION SCAN

Scan the draft answer for weasel words that signal ungrounded assertions:
[ ] No "probably," "should," "typically," "usually," "generally," or "standard practice" used for Okta-specific claims?
    If found: Replace with "No grounded source" or convert to DERIVED if component facts exist at ≥0.9.
    General debugging principles ("400 errors usually mean validation failure") are exempt — only Okta-specific claims are scanned.

## Phase 3.76 — NEGATIVE CLAIM VERIFICATION

Any claim containing "not supported," "does not work," "is not available," "cannot be used," or equivalent:
[ ] Does at least one tool result EXPLICITLY state the negative? (e.g., a doc saying "not supported" or an UNSUPPORTED edge)
    PASS: Tool result contains explicit negative statement.
    FAIL: Negative claim based only on absence of positive results.
[ ] Was a working example searched for before concluding negative?
    PASS: Searched for "feature in context" and got 0 relevant results from 2+ targeted queries.
    FAIL: Concluded negative without searching for the positive case.
[ ] Were all top-3 search results reviewed for contradiction?
    PASS: Top results don't contain evidence supporting the positive case.
    FAIL: A top result mentions the feature but was skipped.

Absence of evidence ≠ evidence of absence. If no explicit negative source exists, the claim is UNKNOWN, not negative.
[ ] Positive-framed absence claims verified?
    TRIGGER: Any claim that an approach "doesn't have" a problem, "won't fail," "handles this
    automatically," or "eliminates" a known issue. These assert the absence of a behavior and
    require the same standard of evidence as explicit negative claims.
    PASS: At least one tool result explicitly states the absence.
    FAIL: Absence inferred from a related feature or mechanism name alone, without a source
    explicitly confirming the problem is gone.
    Managing a problem and eliminating it are not the same claim — verify which one is true.

## Phase 3.8 — PLATFORM VERIFICATION

[ ] Platform ENGINE identified from user's question? (Classic Engine / Identity Engine / unclear)
    IMPORTANT: "OCI" (Okta Customer Identity) is a PRODUCT, not an engine. OCI runs on EITHER engine.
    Do NOT infer Classic from "OCI" alone — ask which engine, or look for engine-specific API signals.
    Classic Engine signals: "Classic Engine", /api/v1/authn, signInWithCredentials, sessionToken, sign-on policy, Org MFA
    Identity Engine signals: "OIE", "Identity Engine", IDX, idx.authenticate, passwordless, authenticator enrollment policy, factor_mode
[ ] platform= param passed to EVERY search() and traverse() call?
    CRITICAL: Sub-queries lose platform context. "MFA_ENROLL" alone has no platform signal.
    When platform is detected from the user's question, Claude MUST pass platform="classic"
    or platform="oie" to every tool call. The tool will surface platform mismatch warnings.
    FAIL: Any tool call without platform= when platform was detected from the question.
[ ] If tool results contain platform_context.warnings: surfaced to user?
    PASS: "This requires OIE. On Classic, the alternative is [X]."
    FAIL: Presenting OIE features as Classic-compatible without caveat.
[ ] Complex auth use case on Classic? (passwordless, factor-first, device trust, MFA-only login)
    → ALWAYS recommend OIE migration for full capability
    → ALSO provide Classic-compatible alternative if one exists
    → Never just say "use OIE" without helping with Classic
[ ] authn API mentioned? → Password is ALWAYS required as primary auth on Classic.
    Any claim that password can be skipped/replaced on Classic = UNVERIFIED.

## Phase 4 — GROUNDING AUDIT

Verify every fact against tool-returned edges. This is an internal check — edge structure is NOT shown in the user-facing answer.

[ ] Every fact maps to a tool-returned edge (from_id → to_id, relationship, confidence)? YES / NO
[ ] UNKNOWN verdicts stated explicitly — not filled with inference? YES / NO
[ ] PARITY_GAP edges surfaced to user? YES / N/A
[ ] UNDOCUMENTED behaviors flagged? YES / N/A

**Rule audit (explicit checkpoint):**
```
Rule 1: Oktanaut tool called before answering?                     [ YES / NO ]
Rule 2: Query = single code-level token, not raw question?         [ YES / NO ]
Rule 3: Gotchas/statement fields read first?                       [ YES / NO ]
Rule 4: No training knowledge used for Okta claims?                [ YES / NO ]
Rule 5: ESCALATE → only guardRail text, nothing else?              [ YES / N/A ]
Rule 6: fetch_article() gate — PROHIBITED for P1/2/3/5?            [ YES / N/A ]
Rule 7: Search-first path followed?                                [ YES / NO ]
Rule 8: check_parity() called for Terraform questions?             [ YES / N/A ]
Rule 9: If traverse() was used, was it targeted and necessary?     [ YES / N/A ]
Rule 10: Customer response gated behind explicit user intent?      [ YES / N/A ]
```
All items must be YES or N/A. A single NO = answer not ready.

## Phase 5 — FORMAT CHECK (canonical gate for presentation skill)

This phase enforces the presentation skill's rules. Every item must pass.

**Answer structure (5 sections, in this order):**
[ ] [1] Statement — bold sentence from highest-confidence edge + 1-2 plain prose sentences? No emoji, no indicators, no source citations.
[ ] [2] Key Facts — 2-4 clean bullets? No sub-bullets, no emoji, no source citations inline. Position = signal (confirmed facts stated as plain facts).
[ ] [3] Derived table — 3-column table (Derivation | Based On | Confidence) if 2+ DERIVED claims? Single derivation → "(derived)" suffix in Key Facts instead.
[ ] [4] What to Do — numbered action steps, copy-pasteable, no indicators? (required for every answer)
[ ] [5] Known Gaps — present if any UNKNOWN claims? Each gap: one bullet + "Verify at:" pointer. Escalation if 3+ gaps OR >30% of claims are UNKNOWN.

**Separation rule (copy-paste safety):**
[ ] `---` horizontal rule separates answer body from metadata footer?
[ ] Above the line: no source URLs, no confidence labels, no emoji, no internal terms? Safe to paste into Salesforce, Jira, Slack, email.
[ ] Below the line: metadata footer with Confidence / Sources / Parity gaps / Undocumented fields?
[ ] Source citations in metadata are full clickable URLs (not bare file paths)?
    PASS: `https://github.com/okta/okta-sdk-golang/blob/master/okta/model_keep_me_signed_in.go`
    FAIL: `okta-sdk-golang/okta/model_keep_me_signed_in.go`
[ ] Verdict answers bundle up to 4 corroborating sources in metadata?

**Plain language (no internal terms in main body):**
[ ] No "edge", "node", "sdk_method", "tf_field", "auth_pattern" — use plain equivalents?
[ ] No confidence numbers (0.95, 0.85) — use position (in body = confirmed, in Known Gaps = uncertain)?
[ ] No `traverse()` syntax — state the relationship directly?

**Brevity:**
[ ] Max 4 bullets in Key Facts?
[ ] Total main body < 200 words (excluding code)?
[ ] Code blocks only for runnable code/config, max 15 lines? Inline code for method names, paths, field names.
[ ] UNKNOWN verdicts: one sentence + pointer, no apology, no hedging?

**Format decision (match conversation shape):**
[ ] Fresh direct question → full structure [1]-[5] + full metadata footer?
[ ] Thread follow-up → compressed prose + inline footer (Xc, Yd)?
[ ] RCA / confirmation → conversational tone, cite inline, omit "What to Do" if no action needed?

**Mandatory edge surfacing (cannot be silently omitted):**
[ ] PARITY_GAP → mentioned in Key Facts AND metadata footer "Parity gaps:" field?
[ ] UNDOCUMENTED → Key Fact: "[behavior] exists in code but is not publicly documented — may change"?
[ ] DEPRECATED → Key Fact with migration pointer?
[ ] UNSUPPORTED → Key Fact: "Okta does not officially support this"?

**Closing:**
[ ] Ends with: *Want to know why I suggested this? Ask me to **cite my reasons**.*?

A single NO = revise before output.

## Scorecard

```
PHASE 0    Stop and think — 3 questions answered?      [ YES / NO ]
PHASE 1    Problem decomposed into named sub-issues?   [ YES / NO ]
PHASE 2    Each sub-issue queried individually?         [ YES / NO ]
PHASE 2.5  Cross-references in docs followed?          [ YES / NO ]
PHASE 3    All cognitive unit tests passed?             [ YES / NO ]
PHASE 3.5  Every claim tagged SOURCED or DERIVED?      [ YES / NO ]
PHASE 3.7  Conflicts resolved, context drift handled?  [ YES / NO ]
PHASE 3.75 No weasel words on Okta claims?             [ YES / NO ]
PHASE 3.76 Negative claims have explicit evidence?     [ YES / NO ]
PHASE 3.8  Platform context passed to all tool calls?  [ YES / NO ]
PHASE 4    Rule audit all YES/N/A?                     [ YES / NO ]
PHASE 5    Format check all passed?                    [ YES / NO ]
```

**All items must be YES. A single NO = answer not ready. Fix it. Do not rationalize.**

## Common Rationalizations (Do Not Accept These)

| Rationalization | Reality |
|---|---|
| "The problem is simple enough to query in one pass" | Simple problems have sub-issues too. Decompose. |
| "The query was close enough" | Exact substring matching has no "close enough." Rewrite with a shorter token. |
| "It's a simple question, no need to call tools" | There is no simple Okta question. Call the tool. |
| "I covered all the sub-issues in one answer" | Covered ≠ queried. Each sub-issue needs its own query. |
| "I'll traverse now because that's the default" | Search first. Traverse only when relationships are the missing evidence. |
| "The answer is technically correct from training" | Training knowledge is not a source. Tool output is. |
| "Zero results on two tries, must go external" | Two tries is not 2–3 targeted attempts. Try a shorter token. |
| "The gotcha already covers it, no need to cite" | Cite it anyway. Uncited claims are untestable. |
| "The authn API has MFA states, so it can do what OIE does" | authn MFA is additive (password + factor). OIE IDX supports factor-first. Different architectures. |
| "I found the feature in okta-auth-js, so it works on Classic" | okta-auth-js has both authn AND idx methods. idx = OIE only. Check which API the method wraps. |
| "The sub-query doesn't need platform context" | Sub-queries ALWAYS need platform. Context is lost during decomposition. Pass platform= to every call. |
| "The search returned 'entitlements' so federated claims are only for entitlements" | Related terminology ≠ behavioral claim. Check the canonical doc. |
| "A pasted case means they want a customer reply" | Case text is context, not intent. Ask or ground first. |
| "Zero traverse edges means the feature doesn't exist" | Zero edges = graph gap, not feature absence. State UNKNOWN. |
| "I'll search for alternatives since the primary question seems answered" | Primary question must be grounded (CONFIRMED/UNKNOWN) before exploring alternatives. |
| "The version in the docs is current enough" | Docs are snapshots. CHANGELOG is the version source of truth. Resolve latest explicitly. |
| "Let me fetch the guide to be thorough" | Every crawled guide is already indexed locally. Search first. fetch_article is for gaps, not thoroughness. |
| "I'll fetch the doc page to get more details" | fetch_article is PROHIBITED for this priority. Use search() and traverse() instead. |
| "The URL is right there in the search results" | URLs in search results are not pre-routing signals. Only user-provided URLs qualify. |
| "The code config covers the admin setup too" | Admin Console and API/SDK are separate layers. Both must be verified for implementation answers. |
| "The fetched article covers everything I need" | If truncated, the middle section may contain critical steps. Check the TOC against what you received. |
| "The SDK says the method is X, so the method is X" | SDK method descriptions are auto-generated and can be wrong. Verify HTTP method against an endpoint node, not a description. |
| "Feature Y handles this, so the problem is gone" | Managing a problem ≠ eliminating it. These are distinct claims — verify the problem is actually gone, not just automated. |

## Development Telemetry (internal only — never shown to user, never appended to answer)

After outputting an answer that passed Phases 0–5, note these metrics mentally for pattern recognition:

```
[TELEMETRY] claims=X(S)+Y(D) | tools=N | routing=SHAPE | revisions=N | words=W
```

- `claims`: SOURCED (S) and DERIVED (D) counts from Phase 3.5
- `tools`: Total Oktanaut tool calls made
- `routing`: Which routing shape was matched (error/terraform/implement/lookup/unknown)
- `revisions`: How many times the draft was revised before all phases passed (0 = clean first pass)
- `words`: Final answer word count (excluding code blocks)

**This is development telemetry, not answer validation.** Binary enforcement (Phases 0–5) is unchanged — if any phase fails, the answer is not output. Telemetry only records metrics from answers that passed.

After 10+ answers, patterns may inform rule refinement:
- High DERIVED ratio → Phase 0 decomposition may need tightening
- High tool count → queries may be too broad
- High revision count on a specific phase → that phase's rule may be unclear
