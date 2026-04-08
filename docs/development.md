# Development

## Local Workflow

```bash
bun install
bun x tsc --noEmit
bun test
```

For a docs-only change, the smallest useful verification is usually the relevant targeted test plus a quick sanity read of the files you changed.

## Repository Map

| Path | Purpose |
| :--- | :--- |
| `src/cli.ts` | CLI surface |
| `src/setup.ts` | setup, cleanup, uninstall, scheduling |
| `src/server.ts` | shared MCP server entrypoint |
| `src/server-*.ts` | host wrappers |
| `src/server-bootstrap.ts` | config, DB, readiness, handler registration |
| `src/tool-call-handler.ts` | tool execution and formatting path |
| `src/tool-registry.ts` | tool definitions |
| `src/mcp-contract.ts` | resource and prompt definitions |
| `src/mcp-handlers.ts` | MCP registration glue |
| `src/indexer.ts` | full graph build |
| `src/sync.ts` | incremental sync |
| `src/crawler.ts` | web crawl refresh |
| `src/db.ts` | schema and queries |
| `src/parsers/` | structural parsing pipeline |
| `src/tools/` | tool implementations |
| `src/enforcer/` | validation and blocking rules |
| `src/hosts/claude/` | Claude-only host adapter code |
| `hosts/claude/` | Claude-only skill content |

## Where to Change What

If you are adding a tool:

- implement it in `src/tools/`
- add or update validation in `src/validation.ts`
- register it in `src/tool-registry.ts`
- cover output shape and behavior in tests

If you are adding a resource or prompt:

- edit `src/mcp-contract.ts`
- if it is Claude-only, put the extra content in `src/hosts/claude/`

If you are changing setup or host installation:

- edit `src/setup.ts`
- check `.mcp.json`
- check the wrapper entrypoints in `src/server-*.ts`

If you are changing indexing:

- edit the relevant parser or extractor
- update `src/indexer.ts` if stage order changes
- update DB behavior in `src/db.ts` if schema or query shape changes

## Host Assets vs Docs

Canonical project docs live under `docs/`.

These files are product assets and should not be treated as the human docs set:

- `CLAUDE.md`
- `.claude/`
- `commands/`
- `agents/`
- `hosts/claude/skills/`

They remain in place because host tooling reads them directly.

## Documentation Policy

- Put user-facing project documentation in `docs/`.
- Keep the root `README.md` short and entrypoint-focused.
- Use `docs/local/` for private notes; it is gitignored.
- Delete stale docs instead of letting multiple truth sources drift.
