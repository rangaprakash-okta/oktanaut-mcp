---
paths:
  - "src/**/*.ts"
---

# P99 Performance Rules

| Rule | Rationale |
|------|-----------|
| **Avoid `console.log` in server paths** | stdout carries the MCP protocol. Use `console.error`. CLI files (`setup.ts`, `cli.ts`, `status.ts`) are exempt. |
| **Batch queries over loops** | One query returning 20 rows outperforms 20 queries returning 1 row each. |
| **Pre-build Maps before loops** | Convert arrays to Maps before iterating. `new Map(arr.map(x => [x.id, x]))` then `map.get()`. O(n) not O(n²). |
| **Use `getStmt()` on hot paths** | `getMeta`, `getCached`, search, traverse use cached prepared statements. Cold paths (startup, CLI) may use `db.prepare()`. |
| **Avoid N+1 queries** | If you call `db.getX()` in a loop, provide a `db.getXBatch()` variant. |
| **Avoid `.find()` inside loops** | Pre-build a Map before the loop. |
| **No heavy work in sort comparators** | Pre-compute into a Map, comparator uses `Map.get()`. |
| **Handle `Promise.race` losers** | Losing promise needs a no-op `.catch()` to prevent unhandled rejection. |
| **`err: unknown` in all catch blocks** | Cast with `instanceof Error`. |
| **Constants in `config.ts`** | Do not hardcode thresholds, timeouts, or sizes. |
| **Confidence from edges, not defaults** | FTS-only results = 0.8 (PROBABLE). 1.0 requires graph corroboration. |
| **Use `?` parameters for SQL** | Do not interpolate variables into SQL query strings. |
| **Cognitive patterns over gotchas** | Skills encode general reasoning patterns, not platform-specific resolution paths. |
