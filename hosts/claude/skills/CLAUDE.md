# skills/ — Claude Behavioral Skills (Source of Truth)

Plain markdown files that define how Claude should use Oktanaut tools. Served as MCP resources via `oktanaut://skill/*` URIs at runtime by `src/skills-loader.ts`.

**Delivery:** `src/skills-loader.ts` reads these files at server startup. `src/server.ts` exposes them as MCP resources. Claude reads the relevant skill resources before composing each answer. No files are copied to `~/.claude/` — delivery is entirely via MCP protocol.

## Files

| File | Purpose |
|---|---|
| routing.md | Tool dispatch by question shape — priority routing table |
| enforcer.md | 5-phase claim validation protocol |
| build-mode.md | 7-step implementation assistance workflow |
| debug-mode.md | 6-phase error/regression debugging workflow |
| corroboration.md | Confidence → assertion mapping rules |
| investigation.md | Always-on investigation principles: Okta ≠ Spec, evidence-first, anti-rationalizations |
| error-handling.md | Tool error vs UNKNOWN handling, partial degradation |
| presentation.md | Answer formatting: Statement → Context → Action → Source |
| edge-cases.md | Edge case handling for ambiguous queries |
| implementation-review.md | Deployment model gate + API contract verification for customer design reviews |
