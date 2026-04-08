import type { ResourceContent, ResourceDefinition } from '../../mcp-contract';
import {
  buildOktaAnswerContractText,
  OKTA_ANSWER_CONTRACT_TITLE,
  OKTA_ANSWER_CONTRACT_URI,
} from '../../okta-answer-contract';

export const GUIDE_RESOURCE_TEXT = `# Oktanaut Routing & Domain Rules

## Input Classification Gate
- Direct question → continue to tool routing
- Context dump / case paste with no explicit ask → ask what the user needs from the case
- Explicit draft request → ground first, draft last
- Ambiguous intent → ask one clarifying question before answering

## Tool Routing (by question shape, first match wins)
| Priority | Question shape                              | First call              | Follow-up                                      |
|----------|---------------------------------------------|-------------------------|------------------------------------------------|
| 1        | Error / unexpected behavior                 | search()                | get_breaking_changes() if a version change is explicit, then targeted traverse() if still needed |
| 2        | Terraform question                          | check_parity()          | search() or targeted traverse() if needed      |
| 3        | Implementation review / design review       | search()                | targeted traverse() only when relationship evidence is needed |
| 4        | Building / implementing                     | search()                | targeted traverse() or fetch_article() if needed |
| 5        | Quick lookup / direct product question      | search()                | targeted traverse() only if relationships matter |
| 6        | Unknown shape                               | search()                | fetch_article() with a specific URL if UNKNOWN |

Default = search() first unless a stronger first tool is obvious.

### fetch_article Gate
\`fetch_article()\` is PROHIBITED for Priority 1, 2, 3, and 5. Permitted only:
- **Priority 4** — after search() + traverse() return UNKNOWN on a sub-issue, AND 2+ local queries returned 0 results
- **Priority 6** — after search() returns UNKNOWN AND a specific URL is available
- **Pre-routing** — a GitHub URL to okta/* appears in the user's own message (not in search results or tool output)

## MANDATORY: Session Gate, Then Canonical Answer Contract
BEFORE outputting ANY Okta answer:
1. Call \`session_start()\` first.
2. Read \`${OKTA_ANSWER_CONTRACT_URI}\`.
3. Treat that resource as the single mandatory contract for the answer.

\`${OKTA_ANSWER_CONTRACT_URI}\` is the canonical entrypoint. It consolidates the critical investigation, corroboration, enforcer, and presentation requirements so the host does not have to infer their dependency order.

## Required Reading (every Okta answer)
| Resource | What it provides | When |
|----------|-----------------|------|
| \`${OKTA_ANSWER_CONTRACT_URI}\` | Canonical single answer contract for Okta answers. Covers investigation, corroboration, enforcer, and presentation obligations. | FIRST resource after \`session_start()\` |
| \`oktanaut://skill/investigation\` | Detailed evidence-first and recommendation discipline | Read when you need the full backing rules |
| \`oktanaut://skill/corroboration\` | Detailed confidence-to-assertion mapping and inference rules | Read when you need the full backing rules |
| \`oktanaut://skill/enforcer\` | Detailed claim-validation phases and gate checks | Read when you need the full backing rules |
| \`oktanaut://skill/presentation\` | Detailed answer structure, citation, and brevity rules | Read when you need the full backing rules |

## Read by Question Shape
| Shape | Resource |
|-------|----------|
| Error / debug / regression | \`oktanaut://skill/debug-mode\` — 6-phase debugging workflow |
| Building / implementing | \`oktanaut://skill/build-mode\` — 7-step implementation workflow |
| Reviewing an implementation / design | \`oktanaut://skill/implementation-review\` — implementation review workflow |
| Tool error or UNKNOWN | \`oktanaut://skill/error-handling\` — error vs UNKNOWN, partial degradation, recovery |
| Ambiguous / mixed / follow-up | \`oktanaut://skill/edge-cases\` — edge cases, disambiguation, version mismatch |

## Confidence Mapping (from corroboration)
- ≥0.9 = CONFIRMED — assert as fact. Cite source.
- 0.75–0.89 = PROBABLE — state as "likely", note uncertainty. CANNOT be used as foundation for inferences.
- <0.75 = UNDOCUMENTED — "exists in code but not publicly documented — behavior may change"
- No result = UNKNOWN — say UNKNOWN, never fill from training data

## Non-Negotiable Rules
- \`fetch_article()\` is PROHIBITED for Priority 1, 2, 3, 5 questions. Only permitted for Priority 4 (after local exhaustion) and Priority 6 (after UNKNOWN + specific URL).
- No Okta fact may be stated without a cited edge from tool output. Training knowledge is forbidden for Okta-specific claims.
- Never stop at "it's a server/org config issue." Name the exact field, toggle, or policy.
- Do NOT draft a customer response from a pasted case unless the user explicitly asked for that output.
- Do NOT treat traverse() as mandatory. Use search/check_parity/get_breaking_changes first, then traverse() only when connected evidence is needed.
- Terraform questions additionally REQUIRE check_parity().
- DEPRECATED results: surface the warning before citing the content.
- PARITY_GAP edges must be explicitly surfaced to the user.
- UNKNOWN = say UNKNOWN. One sentence + where to verify. No apology, no hedging.

## Answer Format (quick reference)
1. **Statement** — one bold sentence, plain language (from edge statement field)
2. **Context** — 2-3 bullets max, plain language
3. **What to do** — ALWAYS required, one concrete action minimum
4. **Source citation** — full clickable URLs, never bare file paths
5. **Source trace footer** — \`Source trace: X SOURCED, Y DERIVED, 0 UNVERIFIED\`

## Traverse Relationship Types (targeted use only)
- IMPLEMENTED_BY — endpoint → SDK method (most common)
- DEMONSTRATED_BY — concept → sample code
- EXPLAINED_BY — feature → documentation
- BREAKS / REPLACED_BY — version migration
- PARITY_GAP — API vs Terraform/SDK gaps
- DOCUMENTED_BY — feature → help doc
- DEPRECATED — end-of-life features

## Decompose Complex Questions (Phase 1)
- Name sub-issues explicitly (e.g. [REFRESH_CONFIG], [ROTATION_BEHAVIOR])
- Each sub-issue gets its OWN separate tool call with a single code-level token
- Never merge sub-issues into one broad query
- One tool call per sub-issue, run independent calls in parallel`;

export const EXPOSED_SKILL_NAMES = [
  'enforcer',
  'corroboration',
  'investigation',
  'presentation',
  'error-handling',
  'edge-cases',
  'debug-mode',
  'build-mode',
  'implementation-review',
] as const;

export const CLAUDE_RESOURCE_DEFINITIONS: ResourceDefinition[] = [
  {
    uri: OKTA_ANSWER_CONTRACT_URI,
    name: OKTA_ANSWER_CONTRACT_TITLE,
    description: 'Canonical single entrypoint for Okta answers. Read immediately after session_start(). Consolidates investigation, corroboration, enforcer, and presentation requirements.',
    mimeType: 'text/plain',
  },
  {
    uri: 'oktanaut://guide',
    name: 'Oktanaut Routing & Domain Rules',
    description: 'Full routing table, canonical Okta answer contract, resource index, confidence mapping, and Okta domain rules. Auto-included in context.',
    mimeType: 'text/plain',
  },
  {
    uri: 'oktanaut://skill/enforcer',
    name: 'Enforcer — 8-Phase Claim Validation',
    description: 'MANDATORY before every Okta answer. Phases 0-5 + 3.5 + 3.75: stop & think, decompose, query, cognitive unit tests, claim classification, assumption scan, grounding audit, format check.',
    mimeType: 'text/plain',
  },
  {
    uri: 'oktanaut://skill/corroboration',
    name: 'Corroboration — Confidence & Inference Rules',
    description: 'Maps confidence scores to assertion language. Governs inference rules: only one level of deduction from ≥0.9 facts. Forbids training knowledge for Okta claims.',
    mimeType: 'text/plain',
  },
  {
    uri: 'oktanaut://skill/investigation',
    name: 'Investigation — Systematic Evidence-First Principles',
    description: 'MANDATORY before every Okta answer. Enforces evidence gathering before recommendations, Okta-over-spec doctrine, auth chain tracing, anti-rationalizations, and 3-strike escalation gate.',
    mimeType: 'text/plain',
  },
  {
    uri: 'oktanaut://skill/presentation',
    name: 'Presentation — Answer Format & Citation',
    description: 'Statement format, citation URLs, brevity rules, source trace footer. Includes statement-format, citation-format, and brevity sub-rules.',
    mimeType: 'text/plain',
  },
  {
    uri: 'oktanaut://skill/error-handling',
    name: 'Error Handling — Tool Errors & UNKNOWN',
    description: 'Distinguishes tool errors from UNKNOWN verdicts. Partial degradation sequence, session recovery, hard stop rules, stale data warnings.',
    mimeType: 'text/plain',
  },
  {
    uri: 'oktanaut://skill/edge-cases',
    name: 'Edge Cases — Disambiguation & Conflicts',
    description: 'Mixed Okta/non-Okta questions, SDK version mismatch, Terraform parity gaps, follow-up routing, confidence conflicts, cache staleness.',
    mimeType: 'text/plain',
  },
  {
    uri: 'oktanaut://skill/debug-mode',
    name: 'Debug Mode — Error Investigation Workflow',
    description: 'Use when user reports errors or regressions. 6-phase workflow: session health → breaking changes → per sub-issue traversal → parity check → compile answer → format.',
    mimeType: 'text/plain',
  },
  {
    uri: 'oktanaut://skill/build-mode',
    name: 'Build Mode — Implementation Workflow',
    description: 'Use when user wants to implement an Okta auth flow. 7-step workflow: auth pattern → OIE/Classic → endpoints → SDK methods → samples → knowledge articles → surface gaps.',
    mimeType: 'text/plain',
  },
  {
    uri: 'oktanaut://skill/implementation-review',
    name: 'Implementation Review — Evidence-First Review Workflow',
    description: 'Use when reviewing an Okta implementation, design doc, or Postman collection. Focuses on auth model fit, endpoint correctness, SDK coverage, gaps, and rollout risk.',
    mimeType: 'text/plain',
  },
];

export function readClaudeResourceContent(
  uri: string,
  skills: Map<string, string>,
): ResourceContent | null {
  if (uri === OKTA_ANSWER_CONTRACT_URI) {
    return {
      uri,
      mimeType: 'text/plain',
      text: buildOktaAnswerContractText(),
    };
  }
  if (uri === 'oktanaut://guide') {
    return {
      uri,
      mimeType: 'text/plain',
      text: GUIDE_RESOURCE_TEXT,
    };
  }

  const skillPrefix = 'oktanaut://skill/';
  if (uri.startsWith(skillPrefix)) {
    const skillName = uri.slice(skillPrefix.length);
    const content = skills.get(skillName);
    if (content !== undefined) {
      return {
        uri,
        mimeType: 'text/plain',
        text: content,
      };
    }
  }

  return null;
}
