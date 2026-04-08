# tests/ — Test Suite

Bun test runner (`bun test`).

## Conventions

- Test files mirror the runtime layout where practical.
- Integration tests use real SQLite files rather than mocking the database layer.
- Mock at API boundaries rather than internal implementation seams.
- `mock-*.test.ts` files cover module seams such as setup, sync, crawler, and indexer.
- Enforcer tests live under `tests/enforcer/`.
- Tests must not write to real user state. Use `OKTANAUT_CONFIG_PATH`, `OKTANAUT_USER_HOME`, and `OKTANAUT_HOME_DIR` for isolation.

## Coverage Areas

| Area | What it covers |
|---|---|
| MCP tools | Search, traverse, parity, article fetch, breaking changes, session start |
| DB layer | Schema, FTS, traversal, cache, prepared statements |
| Parsers | Repo walk, changelog, OpenAPI, Terraform, edge detection, parity |
| Integration | Real DB queries and end-to-end search/session flows |
| Semantic paths | Summary FTS, crash recovery, tier blending |
| Seeds and tiers | Repo tier seeding, CRUD, auto-promotion/demotion |
| Freshness and integrity | Background refresh, repair, health logging |
| Regression tests | Sync cost, error paths, edge cases, mock boundaries |
| Enforcer | Structural checks, trust signals, fail responses, smoke coverage |

## Running Tests

```bash
bun test
bun test tests/tools.test.ts
bun test --filter "search"
```
