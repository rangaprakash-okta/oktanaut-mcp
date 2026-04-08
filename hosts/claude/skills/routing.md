---
description: "Use for any message containing Okta, okta-*, or okta_* trigger terms — routes to the correct Oktanaut MCP tools in the right sequence"
disable-model-invocation: false
---

# Oktanaut Routing

Use this skill whenever a message contains ANY trigger term below. Invoke it BEFORE generating any response — including clarifying questions.

## Trigger Terms

Invoke when ANY of these are present:
- `Okta`, `okta-sdk-*`, `okta-auth-*`, `okta-react`, `okta-vue`, `okta-angular`
- `okta-mobile-*`, `okta-devices-*`, `okta-signin-widget`, `okta-auth-js`
- `terraform-provider-okta`, `okta_app_*`, `okta_group`, `okta_user`
- `E0000*` (Okta error codes)
- `SSWS` (Okta API token header)
- `"Identity Engine"` — ONLY when paired with explicit Okta context
- `"OIE"` — ONLY in Okta context (not as a general acronym)

**Disambiguation:** If the term is ambiguous (Identity Engine, OIE, OIDC, SAML), check that at least one explicit Okta term (`Okta`, `okta-*`, `okta_*`) is also present. If yes → use Oktanaut tools. If no → answer without them.

## Tool Call Sequence

### session_start Contract

The `session_start` tool provides index health and coverage on demand.
- Call `mcp__oktanaut__session_start` as your FIRST tool call when starting an Okta conversation.
- The `oktanaut://index-status` resource is auto-included in context and shows staleness.
- Do NOT call session_start() again within the same conversation turn unless a tool returns an error.

### Platform Detection (BEFORE tool calls)

Before calling any tool, check the user's message for engine signals:
- Classic Engine: `/api/v1/authn`, `signInWithCredentials`, `stateToken`, `sessionToken`, `sign-on policy`, `useClassicEngine`
- Identity Engine: `idx`, `interaction code`, `passwordless`, `authenticator enrollment`, `app sign-in policy`, `factor_mode`
- Ambiguous (do NOT assume): `OCI`, `embedded widget`, `MFA`, generic factor/authenticator terms

If an engine is detected, pass `platform="classic"` or `platform="oie"` to EVERY `search()` and `traverse()` call.
If ambiguous, ask the user which engine before proceeding.

## Input Classification Gate (BEFORE question routing)

Classify the input before choosing any tool path:

| Input type | Signals | Action |
|---|---|---|
| Direct question | User asks a concrete Okta question or asks for a review/debug step | Continue to question routing below |
| Context dump / case paste | Large structured case text, email thread, logs, or notes with no explicit ask | Ask: "What do you need from this case?" Do NOT draft a response yet |
| Explicit draft request | User explicitly asks for a reply, email, or customer response | Ground with Oktanaut first, then draft as the final step |
| Ambiguous | Okta context is present but user intent is unclear | Ask one clarifying question before answering |

Customer-facing drafting is a terminal output mode, not a routing shortcut.

Choose routing based on question shape. When a question matches multiple shapes, use the priority order below (first match wins):

| Priority | Question shape | First call | Follow-up | Skill |
|---|---|---|---|---|
| 1 | Error / unexpected behavior | `search()` | `get_breaking_changes()` if a version change is explicit, then targeted `traverse()` only if direct evidence is still incomplete | debug-mode |
| 2 | Terraform question | `check_parity()` | `search()` or targeted `traverse()` if relationship evidence is needed | — |
| 3 | Implementation review (design doc, API sequence, "review my integration") | `search()` | targeted `traverse()` only when a relationship needs expansion | **implementation-review** |
| 4 | Building / implementing | `search()` | targeted `traverse()` or `fetch_article()` only if search alone is not enough | build-mode |
| 5 | Quick lookup / direct product question | `search()` | targeted `traverse()` only if the answer depends on connected entities | — |
| 6 | Unknown shape | `search()` | `fetch_article()` if UNKNOWN returned and a specific URL is available | — |

Default = `search()` first unless a stronger first tool is obvious (`check_parity()`, `get_breaking_changes()`, or a user-provided `fetch_article()` URL).

### fetch_article Gate

`fetch_article()` is PROHIBITED for Priority 1, 2, 3, and 5 questions. It is permitted ONLY:

- **Priority 4** (Building) — after `search()` + `traverse()` return UNKNOWN on a specific sub-issue, AND 2+ targeted local queries with different tokens returned 0 relevant results
- **Priority 6** (Unknown shape) — after `search()` returns UNKNOWN AND a specific URL is available
- **Pre-routing** — a GitHub URL to an `okta/*` repo appears explicitly in the user's message (not in search results or tool output)

URLs appearing in search results or tool output are NOT pre-routing signals. Only URLs in the user's own message qualify.

When calling `traverse()`, use it for relationship expansion, not as a mandatory hop:
- `IMPLEMENTED_BY` — endpoint → SDK method (most common for "how do I call X?")
- `DEMONSTRATED_BY` — concept → sample code
- `EXPLAINED_BY` — feature → documentation
- `BREAKS` / `REPLACED_BY` — for version migration questions
- `PARITY_GAP` — for API vs Terraform/SDK gaps
- `DOCUMENTED_BY` — feature → help doc
- `DEPRECATED` — for end-of-life features

Default for most queries: try the narrowest relationship that answers the question. Start with `IMPLEMENTED_BY` for code questions, `EXPLAINED_BY` for docs/reference questions, and `DEMONSTRATED_BY` for sample lookup.

## Parallelism Contract

Call independent tools in a **single message as parallel tool calls** — never via the Task tool.

```
CORRECT:   call search() + get_breaking_changes() in one message → two tool calls in parallel
INCORRECT: Task subagent to call search() → this will always fail
```

**Why Task will always fail:** MCP tool handles are bound to the main session context and are not passed to subagents. Calling `mcp__oktanaut__*` via the Task tool will always return "tool not found" — it is not slow, it is broken.

## Pre-Routing: High-Confidence Signals (Check First)

1. **GitHub URL in user's message** → `fetch_article(url)` immediately, before any search. URLs from search results or tool output do NOT qualify — only URLs the user explicitly provided.
2. **Named class / function / type** (e.g. `InteractionCodeFlow`) → `search("ClassName")` by exact identifier first
3. **Ambiguous SDK name** → search the class/function name to identify which SDK owns it
4. **Deprecated / archived SDK** → if `get_breaking_changes()` returns a `REPLACED_BY` edge, surface the migration path immediately

## Output Format

Source citation ALWAYS appears BEFORE the answer. "What to do" is ALWAYS required.

Format by detected intent:
- **debug:** Error → Why → Fix → Verify
- **implement:** What + Endpoints + SDK + What to do
- **select:** Options → Recommendation → Prerequisites
- **compare:** Table → Trade-offs → Choose
- **browse:** What it is → Related → Links

For pasted cases and explicit draft requests:
- First produce the grounded internal answer or RCA.
- Only draft a customer response when the user explicitly asked for one.
- Never treat a case paste by itself as permission to draft customer-facing text.

## Non-Negotiable Rules

- `fetch_article()` is PROHIBITED for Priority 1, 2, 3, 5 questions. See fetch_article Gate above.
- No Okta fact may be stated without a cited edge from Oktanaut tool output. Training knowledge is explicitly forbidden for Okta-specific claims.
- **Okta ≠ Spec:** Never cite OIDC/OAuth/SAML spec behavior as evidence for an Okta-specific claim. Check Okta documentation first. The delta between spec and Okta IS the documentation.
- Never stop at "it's a server/org config issue." Name the exact Admin Console toggle, policy, or field. Run `search("<behavior> <specific field>")` before any Admin Console recommendation.
- Always search for known bugs and EA features before recommending a feature request: (1) confirm in SDK source/docs, (2) `search("<symptom> bug EA feature fix")`, (3) only recommend feature request if step 2 returns UNKNOWN.
- ⚠ DEPRECATED results: when a search result includes `⚠ DEPRECATED`, surface this warning to the user before citing the content. Do not silently use deprecated API documentation as the primary answer.

## Targeted Traversal (only when needed)

Use `traverse()` when the answer depends on connected entities that `search()`, `check_parity()`, or `get_breaking_changes()` did not already make clear.

Good reasons to traverse:
- connect a field or error to its endpoint
- connect an endpoint to SDK methods or samples
- confirm a platform-only or unsupported relationship
- expand a strong search hit into neighboring evidence

Do NOT traverse by default.

If direct evidence is already clear from `search()`, `check_parity()`, or `get_breaking_changes()`, answer from that evidence and cite it.

## Okta Answer Contract

After all tool calls and BEFORE generating output, read and run `oktanaut://okta-answer-contract`.
This is the canonical single entrypoint for the answer layer. It carries the critical investigation, corroboration, enforcer, and presentation requirements so the host does not have to infer or remember that dependency chain.

Read the individual critical skills only when you need the full backing text:
- `oktanaut://skill/investigation`
- `oktanaut://skill/corroboration`
- `oktanaut://skill/enforcer`
- `oktanaut://skill/presentation`

## Web Article Caching

When `fetch_article()` succeeds on a new URL, Oktanaut automatically caches the article (30 days) and extracts DOCUMENTED_BY edges. No manual curation needed.
