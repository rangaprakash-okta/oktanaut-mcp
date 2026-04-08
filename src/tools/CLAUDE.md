# tools/ — MCP Tool Handlers

6 tools exposed via MCP protocol. Each takes validated input (Zod schema in `validation.ts`) and returns structured results.

## Tools

| File | MCP Name | Purpose |
|---|---|---|
| search.ts | `search` | FTS5 two-tier search (chunks + summaries) with BM25 blending, classifier re-ranking, language/source filters |
| traverse.ts | `traverse` | BFS graph traversal with relationship filtering, platform awareness, complexity budget (10K edges max) |
| check-parity.ts | `check_parity` | OpenAPI vs SDK vs Terraform gap detection |
| fetch-article.ts | `fetch_article` | URL fetch with domain allowlist, caching (3d/7d), smart head+tail truncation |
| get-breaking-changes.ts | `get_breaking_changes` | Changelog-based breaking change detection with version range filtering |
| session-start.ts | `session_start` | Index health snapshot — node/edge counts, staleness, coverage, gaps |

## Patterns

- All tools receive `db: DB` as first parameter
- Results include `verdict` field (CONFIRMED / PROBABLE / UNDOCUMENTED / UNKNOWN)
- `verdictFromConfidence()` imported from `config.ts` — not duplicated locally
- `fetch_article` uses `errorResult()` helper for consistent error responses
- Enforcer runs on every tool response except `session_start` (handled in server.ts)

## Dependencies

Tools import from: `db.ts`, `meta.ts`, `config.ts`, `classifier.ts` (search only), `html-to-markdown.ts` (fetch only).
Tools never import from: `server.ts`, `enforcer/`, `parsers/`, `extractors/`.
