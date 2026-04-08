# extractors/ — Tier 2+3 LLM-Powered Extraction

LLM-backed extractors that enrich the knowledge graph with summaries, relationships, and patterns.

## Files

| File | Purpose | LLM usage |
|---|---|---|
| readme-relationships.ts | Extract cross-SDK relationships from README, CHANGELOG, and migration files | LLM-backed |
| widget-api-methods.ts | Extract widget API surface from okta-signin-widget docs | Regex only |
| pattern-relationships.ts | Extract behavioral patterns from help.okta.com pages | LLM-backed |

## LLM Integration

- All LLM calls go through `llm.ts` (`modelFor`, `estimateCost`, `logUsage`)
- Content hash dedup prevents re-processing unchanged files
- Rate limit handling via `classifyError()` from summarizer

## Called By

- `readme-relationships.ts` → called by `indexer.ts` during Tier 3
- `pattern-relationships.ts` → called by `crawler.ts` during web crawl
- `widget-api-methods.ts` → called by `indexer.ts` during Tier 1 (no LLM)
