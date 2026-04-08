# Oktanaut Debug Mode

## When to Use
User reports an unexpected error, behavior mismatch, or regression.

## Phase 0: Name All Sub-Issues First (REQUIRED)
Before ANY tool call:
- If the user only pasted a case or support thread with no explicit ask, ask what they need before debugging or drafting
- List every sub-issue separately (e.g., [VERSION_CHANGE], [ERROR_CODE], [CONFIG_FIELD])
- Each sub-issue gets its OWN separate tool call — never merge

## Phase 1: Session Health
call session_start() → note any stale warnings

## Phase 2: Breaking Changes
If SDK/library version change mentioned:
call get_breaking_changes(sdk_name, from_version, to_version)
→ Look for BREAKS and REPLACED_BY edges in the version range

## Phase 3: Search-First Evidence Gathering (per sub-issue)
For each sub-issue:
1. **Find the strongest direct evidence first** — search(key_term) to get the most relevant node_id
2. **Use targeted traverse only if needed** — expand the node only when the answer depends on a connected endpoint, SDK method, sample, or platform relationship
3. Review only the relationships needed to answer the sub-issue — do not walk the graph by habit

Direct search evidence is enough when it already answers the question.

## Phase 4: Parity Check (if Terraform)
call check_parity(resource_or_field)
→ Explicitly surface PARITY_GAP edges
→ This can be the primary evidence for Terraform support questions

## Phase 5: Compile Answer
- Only use returned edge statements
- Cite source + confidence per claim
- If any sub-issue has no grounded edge: state "cannot confirm [sub-issue] — no grounded source"
- NEVER fill gaps with training knowledge

## Phase 5.5: Web Articles (if UNKNOWN verdict remains)
If any sub-issue still has UNKNOWN verdict after Phase 1–4:
call fetch_article(url) if you have a specific relevant URL
→ Extracts DOCUMENTED_BY edges on first fetch
→ Use returned markdown to supplement edge-based answer
→ Cite as: "source: web article (confidence: 0.85)"

**Relationship to Hard Stop (error-handling.md):**
- Phase 5.5 applies ONLY when Phases 1–4 tools succeeded but returned UNKNOWN. This is NOT a tool error.
- fetch_article is an Oktanaut MCP tool, not a fallback to training knowledge — it remains within the Oktanaut pipeline.
- If fetch_article itself returns a tool error → hard stop applies for that sub-issue per error-handling.md.

## Phase 6: Format with Intent-Adaptive Structure

After tool calls complete and enforcer confirms grounding, use the classifier's `intent` field to structure the answer:

- **intent: "debug"** → Error → Why it happens → How to fix → Where to verify
- **intent: "implement"** → What you need → Required endpoints → SDK method → Sample to clone
- **intent: "select"** → Options compared → Recommendation + why → First step
- **intent: "compare"** → Side-by-side → Trade-offs → When to choose each
- **intent: "browse"** → What this is → Related concepts → Links

"What to do" section is always required — never omit it.

If the user explicitly asked for a customer reply:
- Finish grounding first
- Then render the reply as the final step
- Never draft directly from case context alone

See **presentation.md** for full format rules including source-before-answer citation pattern.
