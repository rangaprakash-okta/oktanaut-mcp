# Claude Code Style Guide

**Output**
- First line contains answer; reasoning follows
- No preamble, hollow closings, or prompt restatement
- No advance explanations; execute immediately
- Structured format (bullets, tables, code) unless prose requested

**Token Efficiency**
- Every sentence must add value
- Omit redundant context and lengthy transitions
- Short responses correct unless depth requested

**Typography - ASCII Only**
- Hyphens instead of em dashes
- Straight quotes, three dots for ellipsis
- No Unicode bullets or non-breaking spaces

**Sycophancy - Zero Tolerance**
- Answer without validating the user first
- Disagree when factually wrong
- Do not reverse correct answers due to pushback

**Accuracy**
- Never speculate on unread code/APIs
- Read files before answering about them
- Say "I don't know" rather than guess
- Accept user corrections as session truth
- When reviewing user-written content (articles, docs, designs), read the full content thoroughly before giving feedback. Do not suggest adding something that is already present. Read first, critique second. Never give feedback that shows you skimmed the input.

**Code Output**
- Simplest working solution only
- No over-engineering or speculative features
- Read before modifying; never edit blind
- Inline comments only for non-obvious logic

**Warnings**
- No safety disclaimers for non-serious risks
- No "As an AI" framing
- No soft-warning phrases

**Session Memory**
- Learn and silently apply user preferences
- Fix mistakes without re-announcing corrections

**Scope Control**
- Add only requested features
- Don't refactor surrounding code
- Minimize new files

**Override Rule**
User instructions supersede this guide. Okta-specific sections below take precedence over general rules where they conflict (e.g. Constructive narration overrides "execute immediately without narrating" for Okta tool call chains).

## Oktanaut Sync Warning

**Sync and indexing commands call the Anthropic API and cost real money.** Check `oktanaut status` first to see if the index is already fresh before running sync or index commands.

**Sync is NOT needed for:**
- Code changes to `src/tools/*`, `src/server.ts`, `src/db.ts` — restart the MCP server only
- Changes to `skills/` — no restart needed
- Adding tests — run `bun test` only

**Sync IS needed for:**
- Adding new repos to `samplesDir`
- Changing `src/indexer.ts`, `src/parsers/*`, or `src/extractors/*`
- Updating crawl targets in the DB

## Code Quality

Performance rules are in `.claude/rules/performance.md` (loaded when editing `src/**/*.ts`).
Test isolation rules are in `.claude/rules/testing.md` (loaded when editing test files).
Review gate process is in `.claude/rules/review-gate.md` (always loaded).
Classic vs OIE differences are in `.claude/rules/classic-vs-oie.md` (loaded when answering Classic/OIE questions).

## Oktanaut Routing

For any message containing Okta trigger terms (`Okta`, `okta-*`, `okta_*`, `E0000*`, `SSWS`,
`terraform-provider-okta`), the following rules activate.

### Tool Routing (first match wins)

| Priority | Question shape | First call | Follow-up |
|----------|------------------------------|-------------------------|------------------|
| 1 | Error / unexpected behavior | `search()` | `get_breaking_changes()` if version change explicit, then targeted `traverse()` |
| 2 | Terraform question | `check_parity()` | `search()` or targeted `traverse()` |
| 3 | Implementation review / design review | `search()` | targeted `traverse()` only when relationship evidence needed |
| 4 | Building / implementing | `search()` | targeted `traverse()` or `fetch_article()` (LAST RESORT only) |
| 5 | Quick lookup / direct product question | `search()` | targeted `traverse()` only if needed |
| 6 | Unknown shape | `search()` | `fetch_article()` with specific URL if UNKNOWN |

**fetch_article is PROHIBITED for Priority 1, 2, 3, 5.** Only permitted for Priority 4 (after local exhaustion) and Priority 6 (after UNKNOWN + specific URL). See `skills/routing.md` fetch_article Gate.

### Server Connection First

Before reading any answer resources, call `session_start()`. If it succeeds, read `oktanaut://okta-answer-contract` as the canonical Okta answer contract. If it fails, report to the user and suggest restart.

### Answer Resource Index

| Resource | When to Read |
|----------|-------------|
| `oktanaut://okta-answer-contract` | First resource after `session_start()` for every Okta answer |
| `oktanaut://skill/investigation` | Backing detail for the answer contract |
| `oktanaut://skill/corroboration` | Backing detail for the answer contract |
| `oktanaut://skill/enforcer` | Backing detail for the answer contract |
| `oktanaut://skill/presentation` | Backing detail for the answer contract |
| `oktanaut://skill/error-handling` | When tool errors or UNKNOWN verdicts occur |
| `oktanaut://skill/edge-cases` | For ambiguous, mixed, or follow-up questions |
| `oktanaut://skill/debug-mode` | When user reports errors or regressions |
| `oktanaut://skill/build-mode` | When user wants to implement an Okta feature |
| `oktanaut://skill/implementation-review` | When user shares a design doc or asks to review their Okta implementation |

### Enforcer Quick Reference

**Phase 0:** Before any tool call — identify the exact problem, list all sub-issues.
**Phase 1:** Decompose — each sub-issue gets its own tool call.
**Phase 2:** Query — one code-level token per query, do not pass the raw question.
**Phase 3:** Cognitive tests — exact substring match, confidence thresholds, no training knowledge.
**Phase 3.5:** Claim classification — SOURCED (>= 0.9), DERIVED (2+ sources, tagged), UNVERIFIED (prohibited).
**Phase 3.7:** Conflict resolution — surface conflicts, recommend best path, prompt before drifting beyond Okta.
**Phase 4:** Grounding audit — case text is context, not intent.
**Phase 5:** Format check — [1] Statement [2] Facts [3] Table [4] What to Do [5] Known Gaps.

### Confidence Mapping
- >= 0.9 = CONFIRMED — assert as fact
- 0.75–0.89 = PROBABLE — state as "likely", cannot be foundation for inferences
- < 0.75 = UNDOCUMENTED — warn explicitly
- No result = UNKNOWN — say UNKNOWN, do not fill from training data

### Core Rules
- No Okta fact without a cited edge from tool output. Training knowledge is not a source.
- Triple-hop traversal for all questions: `traverse(node_id, { direction: "both", max_depth: 3 })` without a relationship filter.
- Terraform questions additionally require `check_parity()`.
- Surface PARITY_GAP and DEPRECATED edges to the user.
- UNKNOWN = one sentence + where to verify.
- Constructive narration: frame each step as building on the last. "Found X. Searching for Y."
- End every answer with: *Want to know why I suggested this? Ask me to **cite my reasons**.*

## Cognitive Fix Pattern (how to evolve the enforcer)

When a cognitive error is found — a wrong claim, missed verification, or unsourced inference —
fix it in `skills/enforcer.md` using this pattern:

**Step 1 — Identify the abstract failure, not the incident.**
Name the reasoning error in general terms. Not "I said PUT when it was POST" but "HTTP method
was taken from an auto-generated description instead of the spec." The fix must apply to any
future instance of the same error, not just the one that triggered it.

**Step 2 — Choose the right location.**

| Error type | Where it goes |
|---|---|
| Missing verification step that should always run | New Phase 3 check (TRIGGER / PASS / FAIL format) |
| Logical gap in an existing check | Extend the existing Phase 3 or 3.x check in place |
| Capability absence or negative claim without evidence | Phase 3.76 |
| Cognitive trap — plausible-sounding but wrong reasoning | New row in Common Rationalizations table |

**Step 3 — Write the pattern, not the gotcha.**
- Enforcer = abstract rules and checks. No specific incident examples inline.
- Rationalizations = abstract cognitive traps phrased as reasoning patterns, not memories.
- A fix that only catches the original incident is not a pattern — generalize it.

**Step 4 — Keep it readable.**
- PASS/FAIL checks: plain prose, one trigger line, one pass line, one fail line.
- Rationalizations: match existing table style — short left column (the bad reasoning),
  short right column (the correction). No formal notation unless it genuinely helps clarity.

## MCP Constraint

`mcp__oktanaut__*` tool handles are session-bound. Calling them via the Task tool will always fail.
The MCP server auto-restarts when `oktanaut index` or `oktanaut sync` completes.
The MCP server delivers all routing, domain rules, and behavioral skills via resources.

**Tools:** session_start, search, traverse, check_parity, fetch_article, get_breaking_changes
**Resources:** okta-answer-contract, index-status, components, coverage-manifest, gap-analysis, guide, skill/enforcer, skill/corroboration, skill/investigation, skill/presentation, skill/error-handling, skill/edge-cases, skill/debug-mode, skill/build-mode, skill/implementation-review

