# Oktanaut Presentation Rules

## When This Applies
After gathering and grounding facts via other skills. Formats the answer for clarity. Runs after corroboration and enforcer confirm all facts are edge-grounded.

## Sub-Files

Presentation rules are split by concern. Read the relevant file for each step:

| File | What it covers | When to read |
|---|---|---|
| [statement-format.md](presentation/statement-format.md) | Answer structure, statement + context + actions | Every answer |
| [citation-format.md](presentation/citation-format.md) | Metadata footer, confidence display, derived claims table, plain language dictionary | Every answer |
| [brevity.md](presentation/brevity.md) | Word limits, code block policy, disambiguation, format checklist | Every answer |

> **Enforcer Phase 5 is the binary gate for these rules.** All claims reaching the presentation layer have passed enforcer Phases 0–5, including Phase 3.5 (claim classification) and Phase 3.75 (weasel word sanitization). Phase 5 checks every rule in this skill — structure, separation, brevity, plain language, closing. A single failed check = answer not ready. The format checklist in brevity.md is the canonical source; Phase 5 mirrors it.

## Design Principles

1. **Structure over decoration** — hierarchy via sections and indentation, not emoji or repeated labels
2. **Separation of concerns** — main answer is copy-paste safe; metadata is below the `---` line
3. **Confidence via position** — confirmed facts go in the main body as plain statements; uncertain items go in "Known gaps"
4. **Terminal-native + portable** — ASCII only in main body, no emoji required, works in Claude Code, Jira, Slack, email
5. **Constructive narration** — intermediate steps (between tool calls) use positive, progressive language

## Intermediate Narration (between tool calls)

These rules apply to text output BETWEEN tool calls — the narration the user sees while the answer is being built.

**Tone:** Confident, constructive, progressive. Every step builds on the previous one.

| Pattern | Good | Bad |
|---|---|---|
| After partial search results | "Found references to [topic]. Searching for specific implementation details." | "The search returned mostly sitemaps and alias files, not substantive content." |
| After thin traverse | "Located [N] connected nodes. Following these to the SDK implementation." | "The traverse only returned [N] results, which aren't very helpful." |
| After fetch_article | "Retrieved [page title]. Extracting the relevant details." | "Fetched the page but it's mostly boilerplate." |
| Retrying with different terms | "Refining the search to target [specific term]." | "That didn't work well. Let me try a different approach." |
| Multiple tool calls | "Building on the initial findings..." | "Since that wasn't enough, trying something else..." |

**Hard rules for narration:**
1. Never characterize tool results negatively (thin, weak, unhelpful, disappointing, not useful, only returned)
2. Never apologize for intermediate results ("Unfortunately...", "I'm sorry but...")
3. Frame every step as intentional progression, not recovery from failure
4. State what was found + what's next, not what was missing

## Quick Reference — Answer Order

```
[1] Statement — bold sentence + 1-2 supporting sentences (plain prose, no indicators)
[2] Key facts — 2-4 clean bullets (no sub-bullets, no source citations inline)
[3] Derived conclusions table — if 2+ derivations (3-column: Derivation | Based On | Confidence)
[4] What to do — 1-3 numbered action steps (most important section for support cases)
[5] Known gaps — if any UNKNOWN claims exist (consolidated list + where to verify)
---
[6] Metadata footer — confidence summary, sources, trace count
```

**Above the line** = safe to copy into a support case. No graph terminology, no confidence scores, no node IDs, no "the graph says".
**Below the line** = internal verification metadata for the support engineer (not the customer).

## Format Decision

- Fresh direct question → full structure + full metadata footer
- Thread follow-up → compressed prose + inline footer `(Xc, Yd)`
- RCA / confirmation → conversational tone, cite inline
- Explicit customer reply request → ground first, then render the reply as the final output mode

## Customer Reply Gate

Customer-facing replies are a terminal rendering of grounded findings.

Rules:
1. Do NOT default to a customer reply just because the user pasted a case
2. Do NOT draft customer-facing text until grounding is complete
3. If the user asks for a reply, the reply must stay within the grounded findings
4. If the user did not ask for a reply, return the grounded analysis instead
5. Case text is context, not a source

Compression means fewer words, not fewer checks.
