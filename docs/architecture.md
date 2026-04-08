# Architecture

## System Overview

Oktanaut has three layers:

1. A host-neutral MCP core in `src/`.
2. Host wrappers in `src/server-claude.ts`, `src/server-codex.ts`, and `src/server-generic.ts`.
3. Claude-only resources and prompt assets in `src/hosts/claude/`, `hosts/claude/`, `.claude/`, `commands/`, and `agents/`.

The wrappers only set profile and output defaults. The shared runtime, database, indexing pipeline, and tool execution path stay in the core layer.

## Runtime Flow

At runtime, the request path is:

1. The selected wrapper sets `OKTANAUT_CLIENT_PROFILE` and `OKTANAUT_OUTPUT_MODE`.
2. `src/server.ts` calls `createServerApp()` and `startServerApp()`.
3. `src/server-bootstrap.ts` loads config, opens SQLite, runs migrations, seeds enforcer rules, and loads Claude skills only when the profile is `claude`.
4. `src/mcp-handlers.ts` registers tools, resources, and prompts.
5. Tool calls flow through `src/tool-call-handler.ts`.
6. `src/tool-registry.ts` executes the tool.
7. The enforcer validates the result.
8. The formatter returns either pretty text or structured JSON, depending on the active output mode.

## Data Model

The database lives in SQLite and is managed by `src/db.ts`.

Main storage groups:

- Graph data: `nodes`, `edges`, `meta`, `repo_tiers`, `manifest_*`
- Search data: `chunks_fts`, `node_summaries`, `summaries_fts`, `content_hashes`
- Web and freshness data: `web_cache`, `url_health`, `crawl_targets`, `crawl_candidates`, `stale_edges`, `sync_log`, `health_log`, `unknown_queries`
- Enforcer data: `enforcer_rules`, `enforcer_audit`, `enforcer_failures`
- Usage data: `llm_usage`

The graph is the system of record for search, traversal, parity checks, and breaking-change lookup.

## Indexing Pipeline

`src/indexer.ts` orchestrates the build pipeline. The current stage plan is:

1. Parse repositories
2. Parse OpenAPI specs
3. Parse changelogs
4. Extract widget API methods
5. Detect structural edges
6. Link help docs
7. Extract SDK error codes
8. Link sample files
9. Link Terraform docs
10. Parse Terraform schemas
11. Detect parity gaps
12. Seed reference data
13. Reconcile stub nodes
14. Optionally run the Tier 2 summarizer
15. Optionally run the Tier 3 README extractor
16. Verify chunk integrity
17. Finalize the index

The indexer uses checkpoints, lock files, and restart hooks so interrupted runs can recover and so running MCP server processes are terminated after a fresh index or sync.

## Freshness and Background Work

`session_start` is the trigger point for background freshness checks. `src/freshness-guard.ts` may spawn background work for:

- SDK repo sync
- OpenAPI refresh
- web crawl refresh
- summary refresh

Other tools do not trigger background refresh. This is deliberate because the read-only tool path is meant to stay local unless the caller explicitly uses `fetch_article`.

## Host Layering

The project now separates host-neutral and host-specific concerns:

- Core MCP server: `src/`
- Claude resource definitions: `src/hosts/claude/`
- Claude skill and prompt assets: `hosts/claude/`, `.claude/`, `commands/`, `agents/`

Claude-only resources are loaded through the Claude profile. Codex and generic profiles expose only the core operational resources.

## Repository Map

| Path | Role |
| :--- | :--- |
| `src/cli.ts` | CLI entrypoint |
| `src/setup.ts` | install, cleanup, uninstall, scheduling |
| `src/server.ts` | shared server bootstrap |
| `src/server-bootstrap.ts` | app creation and startup lifecycle |
| `src/mcp-handlers.ts` | MCP registration |
| `src/tool-call-handler.ts` | tool execution, enforcer, formatting |
| `src/tool-registry.ts` | tool definitions and execution |
| `src/indexer.ts` | full index orchestration |
| `src/sync.ts` | incremental repo sync |
| `src/crawler.ts` | allowlisted web crawl |
| `src/db.ts` | SQLite schema and queries |
| `src/parsers/` | structural parsers |
| `src/tools/` | MCP tool implementations |
| `src/enforcer/` | structural validation and failure handling |
| `src/hosts/claude/` | Claude-only resources and loaders |
