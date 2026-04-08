# Statement & Answer Structure

## When This Applies
Formatting the answer structure. Read after corroboration and enforcer confirm all facts are edge-grounded.

## Decision Routing (check FIRST)

If the tool result contains an ESCALATE verdict or `_meta.decision === "ESCALATE"`:
→ Output ONLY the guardRail text verbatim. Stop. Nothing else. No formatting.

If the tool result is an ANSWER:
→ Use the structure below.

## Confidence-Gated Caveat

For medium confidence (PROBABLE, 0.75–0.89), add a one-line caveat after the context:
> "Note: some facts are based on samples — verify against your SDK version."

Do not change the format. Do not expand the length.

## Source Rule — Verdict Bundling (metadata section)

When the statement is a **verdict** (documented behavior, by design, limitation, not a bug), the metadata footer must include ALL corroborating sources — not just one. Non-verdict factual statements use single strongest source.

**Verdict trigger words:** documented behavior, expected, by design, not a bug, Classic Engine limitation, Identity Engine only, unsupported.

**Max sources per bundle:** 4 in metadata. Pick the 4 most authoritative (implementation-level > usage-level > help-doc).

**Definition of "corroborating":**
- ✓ Same conclusion, different reasoning levels (implementation-level + usage-level)
- ✓ Same conclusion, different contexts (SDK example + API reference + help doc)
- ✗ Related but distinct claims (e.g., "feature A is deprecated" vs. "feature A has a known bug")

**Implementation vs usage priority:** Prefer `sdk_method`/`endpoint` edges (implementation-level) over `sample_file` edges (usage-level). If only usage-level data is available, note in metadata: "behavior inferred from usage patterns."

## Mandatory Edge Surfacing

These edge types MUST be surfaced to the user when present in tool results — they cannot be silently omitted:

- **PARITY_GAP** — surface in metadata footer "Parity gaps:" field AND mention in Key Facts
- **UNDOCUMENTED** — surface as a Key Fact: "[behavior] exists in code but is not publicly documented — may change"
- **DEPRECATED** — surface as a Key Fact with migration pointer
- **UNSUPPORTED** — surface as a Key Fact: "Okta does not officially support this"

## Answer Structure (always in this order)

### [1] Statement — bold sentence + plain-language summary

Lead with the `statement` field from the highest-confidence edge (>=0.9) as a bold sentence. Follow with 1-2 supporting sentences in plain prose. No emoji, no indicators, no source citations.

**Good:**
```
**The okta_app_oauth resource wraps PUT /api/v1/apps/{appId} but several fields lack documented API equivalents.**

This creates ambiguity when porting between Terraform and direct API calls. Some fields are TF implementation details not exposed by the OpenAPI spec.
```

**Bad:**
```
✓ **The `okta_app_oauth` resource wraps `PUT /api/v1/apps/{appId}` and exposes 20+ fields, but several TF fields have parity gaps against the OpenAPI management spec.**
- source: [terraform-provider-okta/docs/resources/app_oauth.md](URL) — documented resource, confirmed
- source: traverse `okta_app_oauth.profile` → WRAPPED_BY → `PUT /api/v1/apps/{appId}`, confirmed
```

### [2] Key Facts — clean bullets, no sub-bullets

2-4 bullets. Each is a single sentence or short fact. No emoji, no confidence indicators, no source sub-bullets. Confirmed facts are stated as plain facts. Position = signal (if it's here, it's well-grounded).

**Good:**
```
- refresh_token_rotation defaults to STATIC when omitted
- label and status have no documented OpenAPI equivalent
- 20+ fields wrap the Apps API endpoint
```

**Bad:**
```
- ✓ `okta_app_oauth.refresh_token_rotation` wraps `PUT /api/v1/apps/{appId}` — default is `STATIC`
  - source: [terraform-provider-okta/CHANGELOG.md](URL), confirmed
```

### [3] Derived Conclusions Table — only if 2+ derivations

Placed between Key Facts and What to Do. Single derivation stays as a plain sentence in Key Facts with "(derived)" suffix. See citation-format.md for table spec.

### [4] What to Do — required, always present, cleanest section

The most important section for support cases. Numbered action steps. No indicators, no metadata. Directly copy-pasteable.

**Scope by intent:**
- Debug questions → "How to fix this error"
- Implement questions → "First step in implementation"
- Browse questions → "Where to learn more"

**Version-pinned commands:** When "What to Do" includes SDK install, CDN, or dependency commands:
- Pin to the resolved latest version: `npm install @okta/okta-auth-js@7.8.0` (not bare `npm install @okta/okta-auth-js`)
- CDN URLs use the resolved version, not the version from a cached doc
- Add the GitHub releases URL in the metadata footer for verification

**Good:**
```
What to do:
1. Consult the terraform-provider-okta source for exact field mappings
2. Test parity-gapped fields in a dev org first
3. Run terraform plan after manual API changes to detect drift
```

### [5] Known Gaps — only if UNKNOWN claims exist

Consolidated section listing what is not covered. Each gap gets one bullet with a "Verify at:" pointer or "Confirm with Okta Support." If 3+ gaps OR >30% of claims are UNKNOWN, add escalation suggestion.

**Language rule:** State what is not covered in plain language. Do not reference the graph, the index, nodes, edges, or any Oktanaut internals.

**Good:**
```
Known gaps:
- No v7-specific migration guide for token refresh. Verify at: https://github.com/okta/okta-auth-js/releases
- Browser-only SPA usage with Okta Verify is not documented here. Confirm with Okta Support.

If these gaps affect your case, reach out to your team lead or the relevant SME.
```

**Bad:**
```
Known gaps:
- The graph does not contain detailed migration guide content for v7 → v8
- The graph has no evidence that v8 specifically breaks Okta Verify
- The PAM API endpoints in the graph have no SDK implementation edges (0 edges on traverse)
```

## Conversation Context

Read the conversation shape before choosing density:
- Fresh direct question → full structure [1]-[5] + metadata footer
- Thread follow-up / adding context → compressed prose + inline citation, no forced headers
- RCA / confirmation thread → conversational tone, cite inline, omit "What to do" unless action is genuinely needed

Compression means fewer words, not fewer checks.

## Cite-My-Reasons Invite

End every answer with this exact line:
*Want to know why I suggested this? Ask me to **cite my reasons**.*

When the developer asks to cite reasons:
1. **Name the decision** — what was recommended
2. **Cite the data** — which tool result fields matched (node_id, confidence, relationship type, source file)
3. **Call out gotchas** — if the tool returned gotchas, explain why they're relevant
4. **One alternative** — briefly mention if a different approach exists and why this was preferred
5. Keep it under 150 words
