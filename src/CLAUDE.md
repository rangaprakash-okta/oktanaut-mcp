# src/ — Oktanaut Source

MCP server for the local Okta knowledge graph.

## Architecture

```
server.ts          MCP entry point — tools, resources, prompts, enforcer, skill delivery
├── tools/         6 MCP tool handlers (search, traverse, parity, fetch, breaking, session)
├── enforcer/      Structural validation pipeline (deterministic checks → trust signals, no LLM)
├── parsers/       Tier 1 structural indexing (repo walker, edge detector, changelog, OpenAPI, TF)
├── extractors/    Tier 2+3 LLM-powered extraction (README relationships, patterns, widget API)
├── seeds/         Static seed data (repo tiers, auth types, deprecated repos, behavioral facts)
├── skills-loader.ts  Reads hosts/claude/skills/*.md, generates ~/.claude/CLAUDE.md, serves MCP resources
├── config.ts      Constants, thresholds, shared helpers, config loader
├── db.ts          SQLite schema (20 tables), 70+ exports, FTS5, prepared statements
├── validation.ts  Zod schemas for all tool inputs
└── llm.ts         Model routing, cost estimation, usage logging
```

## Dependency Layers (imports flow DOWN only)

```
server.ts → tools/, enforcer/, classifier, formatter, freshness-guard, data-manager, skills-loader
tools/    → db.ts, meta.ts, config.ts
enforcer/ → db.ts, config.ts
parsers/  → db.ts, config.ts
extractors/ → db.ts, llm.ts, config.ts
skills-loader.ts → config.ts, log.ts
config.ts → paths.ts, policies.ts
```

## Key Conventions

- All constants in `config.ts` with comments — never hardcode thresholds, timeouts, or sizes
- `verdictFromConfidence()` and `errorMessage()` are shared helpers in config.ts
- `err: unknown` in all catch blocks, never `any`
- No `.js` extensions in imports
- Every catch block logs or rethrows — no silent swallowing

## Error Return Conventions

Consistent across the codebase — callers know what to expect:

| Return type | Convention | Example |
|---|---|---|
| Lookup (single item) | `T \| null` — null means "not found" | `db.getNode()`, `classifier.classifyQuestion()` |
| Collection | `T[]` — empty array means "no results" | `getChangedFiles()`, `getRepoDirs()` |
| Numeric | `0` — zero means "nothing counted/estimated" | `estimateCost()`, `removeGhostNodes()` |
| Critical operations | **throw** — never return error signals | `acquireLock()`, `db.migrate()` |

**Rule:** If a function can fail in a way the caller must handle differently from "not found", it must **throw**. Best-effort functions (logging, cost estimates, background refresh) return safe defaults.

## Files at src/ Root

| File | Purpose |
|---|---|
| server.ts | MCP server entry |
| db.ts | SQLite schema, CRUD, FTS5, traversal, prepared statements |
| config.ts | Types, constants, thresholds, shared helpers, config loader |
| sync.ts | Tier-filtered and full sync orchestrator |
| setup.ts | Interactive setup, cleanup, MCP registration, uninstall |
| crawler.ts | Allowlisted web crawl with edge extraction |
| indexer.ts | Tier 1 to Tier 3 indexing orchestration |
| summarizer.ts | File summarization with content-hash dedup, quality validation, circuit breaker |
| discovery.ts | Coverage manifest: GitHub org scan, repo tree walking, sitemap crawl |
| formatter.ts | MCP tool output formatting and trust signals |
| status.ts | CLI health check and Kaizen report |
| classifier.ts | Query classification for search re-ranking |
| data-manager.ts | Startup integrity checks and repair |
| freshness-guard.ts | Background refresh of stale data |
| llm.ts | Model routing, cost estimation, usage logging |
| cli.ts | Commander-based CLI |
| validation.ts | Zod input schemas |
| logger.ts | JSON logging |
| meta.ts | META key registry |
| ui.ts | CLI output helpers |
| html-to-markdown.ts | HTML to Markdown conversion |
| restart-server.ts | MCP server restart after sync |
