# Citation Format

## When This Applies
Formatting source citations and metadata in Oktanaut answers. All citations go in the metadata footer below the `---` separator — not inline with the main answer.

## The Separation Rule

**Above the `---` line:** Main answer body. Clean prose, no source URLs, no confidence labels. Safe to copy into a support case.

**Below the `---` line:** Metadata footer. Confidence summary, full source URLs, trace counts. Internal verification only.

## URL Conversion

Convert node IDs to full clickable URLs:

| Node ID pattern | URL format |
|---|---|
| `file:{repo}/{path}` | `https://github.com/okta/{repo}/blob/master/{path}` |
| `file:okta-developer-docs/packages/@okta/vuepress-site/docs/{path}` | `https://developer.okta.com/docs/{path}` |
| help.okta.com content | Use the original help.okta.com URL |
| OpenAPI spec references | `https://developer.okta.com/docs/api/openapi/okta-oauth/` (or relevant spec page) |

## "Where Is This Documented?" — Always Show Web Links

When the user asks where something is documented, or when citing documentation sources:

1. **Always present the public web URL** — not the local file path, not the GitHub blob link alone
2. **Prefer developer.okta.com links** over GitHub source links for documentation questions
3. **Supplement with GitHub source** only when the user needs implementation-level detail

**Resolution order for documentation links:**
1. `developer.okta.com/docs/...` — official developer docs (preferred)
2. `help.okta.com/...` — admin/end-user docs
3. `github.com/okta/{repo}/...` — source-level reference (secondary)
4. Local file path — never show to user; convert to web URL first

**If no web URL can be derived:** State the source repo and file path, then add: "This is available in the [repo name] source but may not have a dedicated public docs page."

**Common documentation URL patterns:**

| Topic area | Web URL |
|---|---|
| OAuth/OIDC API reference | `https://developer.okta.com/docs/api/openapi/okta-oauth/` |
| OAuth guides (client credentials, auth code, etc.) | `https://developer.okta.com/docs/guides/implement-grant-type/{flow}/main/` |
| Management API reference | `https://developer.okta.com/docs/api/openapi/okta-management/` |
| Terraform provider | `https://registry.terraform.io/providers/okta/okta/latest/docs` |
| SDK reference (language-specific) | `https://github.com/okta/{sdk-repo}` |
| Help articles | `https://help.okta.com/...` (use original URL from tool results) |

This rule is non-negotiable. A local `~/.oktanaut/samples/` path is never a valid citation in a user-facing answer.

## Metadata Footer Format

Always separated from the main answer by a `---` horizontal rule.

**Full format (fresh direct questions):**
```
---
Confidence:  X confirmed, Y derived, Z gaps
Sources:     [abbreviated source names, comma-separated]
Parity gaps: [field names if applicable, or "none"]
Undocumented: [behaviors flagged as undocumented, or "none"]
```

**Verdict bundle format** (when statement is a verdict — documented behavior, by design, etc.):
```
---
Confidence:  X confirmed, Y derived, Z gaps
Sources:     [source 1], [source 2], [source 3]
             [source 4] (max 4 corroborating sources)
Parity gaps: [field list or "none"]
```

**Compressed format (thread follow-ups):**
```
(Xc, Yi)
```

Where `c` = confirmed, `d` = derived. Inline at end of prose.

## Confidence Labels (metadata only)

Never show confidence numbers in the main answer. In the metadata footer, use plain words:

| Confidence | Metadata label |
|---|---|
| CONFIRMED (>=0.9) | `confirmed` |
| PROBABLE (0.75-0.89) | `likely` |
| UNDOCUMENTED | `confirmed — not publicly documented` |
| UNSUPPORTED | `unsupported — Okta does not officially support this` |
| UNKNOWN | `gap` |
| DERIVED | `derived` |

## Derived Claim Format

### Single derivation (inline in Key Facts)

State as a plain fact with "(derived)" suffix:
```
- MFA-only re-challenge requires Identity Engine (derived)
```

### Multiple derivations (table)

When 2+ claims are tagged DERIVED, consolidate into a 3-column table placed between Key Facts and What to Do:

```
Derived from confirmed facts:

| Derivation | Based On | Confidence |
|-----------|----------|------------|
| Session satisfies ACR silently | "prev authenticators" + 2fa:any definition | Confirmed |
| max_age forces pwd+MFA, not MFA-only | "restrictive policy first" + max_age docs | Confirmed |
| MFA-only re-challenge requires OIE | OIE evaluation model vs Classic model | Confirmed |
```

**Table rules:**
- No emoji, no row numbers — the table position is the order
- "Based On" column quotes the source facts being combined
- "Confidence" column uses plain words (Confirmed/Likely)
- Max 5 rows. If more, the answer is over-deriving — decompose further
- Header "Derived from confirmed facts:" is bold, not an H3

## UNKNOWN Verdict Format

One sentence + where to look. No apology, no hedging. Goes in the "Known gaps" section, not inline.

**Good:** `No grounded source for this. Check the SDK changelog or developer.okta.com to verify.`
**Bad:** `I'm sorry, I wasn't able to find this in the knowledge graph...`

## Plain Language Dictionary

Never use internal terms in user-facing answers — neither above NOR below the `---` line:

| Internal Term | Say This Instead |
|---|---|
| `sdk_method` | "SDK method" |
| `tf_field` | "Terraform field" |
| `auth_pattern` | "auth flow" |
| `edge`, `node` | never say these — state the relationship directly |
| confidence numbers (0.95, 0.85) | use plain words (high, moderate, low) — even in the metadata footer |
| "the graph" / "the index" | never say — state what is or isn't documented |
| "Grounds:" | never say — just list the source URL |
| internal class names (BaseForm, BaseInput) | describe the behavior, not the class |
| i18n keys | omit unless the user explicitly asked |
| `traverse(X, "RELATIONSHIP")` | never say — state the relationship directly |
| "0 edges on traverse" | say "not documented here" or "no coverage for this" |

## Metadata Footer Source Format

Each source in the footer is a URL + plain-language confidence label. No raw numbers, no "Grounds:" labels.

**Good:**
```
---
Confidence: high
Sources:
- https://github.com/okta/okta-auth-js/blob/master/lib/oidc/TokenManager.ts — confirmed
- https://github.com/okta/okta-auth-js/blob/master/CHANGELOG.md — confirmed
- https://developer.okta.com/docs/guides/oie-embedded-common-refresh-tokens/ — likely
```

**Bad:**
```
---
Confidence: high
Sources:
- https://github.com/okta/okta-auth-js/blob/master/lib/services/AutoRenewService.ts | 0.80
  Grounds: autoRenew behavior, expiry-based renewal loop
- https://github.com/okta/okta-auth-js/blob/master/lib/oidc/mixin/index.ts | 0.80
  Grounds: tokenManager.renew(key ?? 'accessToken') API shape
```
