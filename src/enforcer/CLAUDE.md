# enforcer/ — Response Validation Pipeline

Structural validation that runs on every MCP tool response before returning to Claude. Always on by default. No LLM calls.

## Pipeline Flow

```
Tool result arrives
  → index.ts: orchestrates pipeline
    → structural-checks.ts: deterministic structural checks (no LLM)
    → trust-signals.ts: builds confidence/freshness metadata for PASS results
    → fail-response.ts: builds structured error for FAIL results
    → rules-loader.ts: seeds 6 structural rules on startup
    → types.ts: shared types, verdicts
```

## Files

| File | Purpose |
|---|---|---|
| index.ts | Pipeline orchestrator |
| structural-checks.ts | Structural checks for verdicts, confidence, URLs, injection, and staleness |
| fail-response.ts | Structured failure responses with suggested actions |
| trust-signals.ts | Confidence, freshness, and source-diversity metadata for pass responses |
| rules-loader.ts | Seeded structural rules for `enforcer_rules` |
| types.ts | Shared validation, result, and verdict types |

## Key Types

- **EnforcerVerdict**: `PASS` | `PASS_WITH_CAVEATS` | `FAIL`
- **RiskLevel**: `GREEN` | `YELLOW` | `RED`
- Failure categories include `NO_DATA`, `INDEX_STALE`, `CONFIDENCE_MISMATCH`, `PARITY_GAP`, and `SDK_FAMILY_MISMATCH`

## Config Dependencies

- `CONFIDENCE_CONFIRMED`, `CONFIDENCE_PROBABLE`, `CONFIDENCE_PROBABLE_MAX` from config.ts
- Enforcer mode (`block`/`audit`/`off`) from OktanautConfig
