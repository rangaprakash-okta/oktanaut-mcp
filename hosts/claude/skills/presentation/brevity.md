# Brevity & Format Rules

## When This Applies
Final formatting check before outputting any Oktanaut answer.

## Brevity Rules

- Max **4 bullets** in Key Facts section
- Max **200 words** in main answer body (above the `---` line)
- Code blocks: only for runnable code, max **15 lines**. If longer: link to the file with line reference
- Total answer: **5 sections max** (Statement, Key Facts, Derived Table, What to Do, Known Gaps) + metadata footer

## Code Block Policy

Use code blocks for: actual runnable code, config excerpts, API request/response bodies.
Use inline code for: API paths, method names, field names, file names, error codes.
Never put just a method name or file path in a code block.

## Disambiguation: Choosing Between Conflicting Results

1. **Prefer specificity** — component-scoped node beats a general one
2. **Prefer behavioral seeds** over auto-extracted edges
3. **Surface conflicts** — if two edges contradict, state both with sources
4. **Component-specific + general both present** — answer from component-specific first

## Known Gaps Section

When any claims are tagged UNKNOWN, consolidate into a "Known gaps" section after "What to do."

Each gap gets:
- One bullet describing what's unknown
- An indented "Verify at:" line with a pointer

**Escalation trigger (dual rule):** When **3+ claims** are UNKNOWN **OR** UNKNOWN claims exceed **30% of total claims**, add escalation suggestion at the end of the Known Gaps section:

```
If these gaps affect your case, reach out to your team lead or the relevant SME.
```

## Metadata Footer

Separated from the main answer by `---`. Contains verification data only.

**Full format (fresh direct questions):**
```
---
Confidence:  X confirmed, Y derived, Z gaps
Sources:     [abbreviated source names]
Parity gaps: [field list or "none"]
```

**Compressed format (thread follow-ups):**
```
(Xc, Yd)
```

## Copy-Paste Rule

Everything ABOVE the `---` line must be directly pasteable into Salesforce, Jira, Slack, or email without looking like system output. No emoji, no confidence labels inline, no source URLs in the body, no references to "the graph" or "the index."

Everything BELOW the `---` line is verification metadata for the support engineer (not the customer). Use plain words for confidence (high/moderate/low), list source URLs without "Grounds:" labels, and do not show raw confidence numbers (0.80, 0.90).

## Format Check (canonical source — Enforcer Phase 5 mirrors this)

> This checklist is the single source of truth for answer formatting. Enforcer Phase 5 gates these same rules with explicit PASS/FAIL. If you update this list, update Phase 5 to match.

- [ ] Statement is 1-2 bold sentences + plain prose summary, no indicators?
- [ ] Key Facts are 2-4 clean bullets — no sub-bullets, no emoji, no source citations inline?
- [ ] Derived table present (3-column) if 2+ derivations?
- [ ] What to Do is numbered, actionable, copy-pasteable?
- [ ] Known Gaps section present if any UNKNOWN claims exist?
- [ ] Escalation suggestion present if 3+ gaps OR >30% gaps?
- [ ] `---` separator before metadata footer?
- [ ] All source URLs in metadata footer only (not in main body)?
- [ ] No jargon, no confidence numbers, no internal terms (edge, node, graph, index, traverse, Grounds) anywhere in output?
- [ ] Total main body < 200 words (excluding code)?
- [ ] No emoji anywhere in the output?
- [ ] Ends with cite-my-reasons invite?

A single NO = revise before output.
