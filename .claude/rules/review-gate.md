# Post-Change Review Gate

Every code rewrite or significant change must pass all 6 gates before completion. Fix first, verify last.

| Phase | Gate | What | How |
|-------|------|------|-----|
| Fix | **1. Hygiene** | No unused imports, dead code, commented-out code, TODO debris, inconsistent naming | Scan changed files for lint-level cleanup |
| Fix | **2. Security** | No SQL injection, no stdout leaks, no unbounded inputs | Check for OWASP patterns in changed code |
| Fix | **3. Performance** | P99 rules: no N+1, no .find() in loops, getStmt() on hot paths, batch over loop | Code reviewer agent with P99 checklist |
| Fix | **4. Quality** | Correctness, plan alignment, convention adherence | Code reviewer agent against CLAUDE.md rules |
| Verify | **5. Tests** | Add tests covering new/changed behavior | `bun test`  - all pass, new tests for new code |
| Verify | **6. Adversarial** | Edge cases, boundary conditions, orphaned data, cycles, empty inputs | Dedicated adversarial test cases that try to break the change |

Fix all issues found before marking work complete.

## Automated Quality Gate

`scripts/quality-gate.sh` runs via Claude Code hook before `git merge` and `git push`. It checks:
- No `console.log` in server paths
- No inline `errorMessage` pattern (use `errorMessage()` from `config.ts`)
- No hardcoded confidence thresholds (use `CONFIDENCE_*` constants)
- No excessive `.find()` usage
- `bun test` passes

Run `bash scripts/quality-gate.sh` manually to verify before committing.
