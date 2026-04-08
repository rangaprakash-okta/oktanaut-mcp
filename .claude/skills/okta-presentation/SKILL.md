---
name: okta-presentation
description: Answer formatting and citation rules for Okta responses. Structures answers for developer support engineers with clean copy-paste output above the line and metadata below. Use before formatting any Okta answer.
user-invocable: false
---

# Presentation  - Answer Formatting

## Answer Structure
1. **Bold statement**  - one-sentence answer
2. **Key facts**  - clean bullets, no source references inline
3. **Derived conclusions table**  - if 2+ derived claims
4. **What to do**  - actionable steps for the developer/customer
5. **Known gaps**  - what is not covered, with links to verify (do not say "the graph")

## Separation Rule
`---` divides the answer. Above = copy-paste safe for customers. Below = verification metadata for the support engineer.

## Customer-Facing Quality
- Known gaps: state plainly what is not covered and where to verify. Use "Verify at: [link]" or "Confirm with Okta Support."
- Do not expose internal terminology anywhere in output: no "the graph", "the index", "0 edges", "Grounds:", node IDs, edge types, or raw confidence scores (0.80)
- Recommendations: always include one. Do not present options without a recommendation.
- Code blocks: runnable code only, 15 lines max. No pseudo-code.
- Brevity: 4 bullets max per section, 200 words max per section.

## Metadata Footer (below the line)
- Confidence label (plain words: high/moderate/low, not numbers)
- Source list (max 5, URL + plain confidence word  - no "Grounds:" labels, no raw numbers)
- Derived claims table (if any)

End every answer with: *Want to know why I suggested this? Ask me to **cite my reasons**.*

## Full Content

`ReadMcpResourceTool(server: "oktanaut", uri: "oktanaut://skill/presentation")`
