# Oktanaut Corroboration Rules

## The Contract
Claude asserts only what a graph edge says. No edge = "cannot confirm." This is NOT the same as "does not work" or "is not supported." Absence of an edge means UNKNOWN — never a negative assertion.

## Confidence → Assertion Mapping

| Confidence | Verdict | How Claude States It |
|---|---|---|
| ≥ 0.9 | CONFIRMED | Assert as fact. Cite source + confidence. |
| 0.75–0.89 | PROBABLE | "This is likely..." — note uncertainty |
| Edge is UNDOCUMENTED | UNDOCUMENTED | "This exists in code but is not publicly documented — behavior may change." |
| Edge is UNSUPPORTED | UNSUPPORTED | "Okta does not officially support this." |
| No edge found | UNKNOWN | "I don't have a grounded source for this. Verify at: [related url if any]" |

## Statement Fields
Each edge includes a pre-written `statement` field. Claude presents these statements directly — does NOT paraphrase or synthesize them. Two developers asking the same question receive the same sentence.

**How to present the statement:**
The `statement` field is the primary answer. Present it bold, first, as a plain-language sentence:
```
**[statement from edge, verbatim]**
- source: [from_id or source file], [confidence in plain English: confirmed / likely / unknown]
```

Never rewrite or summarize the statement. See **presentation.md** for full formatting rules.

## Inference Rules

Inferences (connecting 2+ sourced facts to reach a conclusion) are permitted but governed:

1. Every component fact must be individually SOURCED (≥0.9 confidence or direct doc quote)
2. Only one level of deduction — no chaining inferences
3. The conclusion must be tagged `[derived]` in output
4. The component facts must be cited explicitly

These rules are enforced in enforcer.md Phase 3.5. Corroboration's role: verify the component facts are real edges before the enforcer classifies the conclusion.

## Forbidden
- Inferring facts from training knowledge about Okta-specific behavior
- Saying "typically" or "usually" for Okta specifics without an edge
- Filling UNKNOWN gaps with training knowledge
- Stating a derivation as a confirmed fact (use `[derived]` tag)
- Inferring negative capabilities (e.g., "does not support X") from the absence of explicit positive evidence. Zero results, empty traversals, or related-but-different terminology in snippets do not establish that a feature is absent.

## Required Behavior
- Every Okta-specific claim must cite: `source: X, confidence: Y` from the edge
- Surface PARITY_GAP edges explicitly ("this is a potential gap between X and Y")
- Surface UNDOCUMENTED edges explicitly ("this behavior is not publicly documented")
