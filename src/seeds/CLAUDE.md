# seeds/ — Static Seed Data

Hard-coded domain knowledge that bootstraps the knowledge graph. All seed functions are idempotent (safe to call multiple times).

## Files

| File | Purpose |
|---|---|---|
| repo-tiers.ts | Repo tier assignments that control sync frequency |
| auth-types.ts | Auth-type seeds with OIE and Classic platform edges |
| deprecated-repos.ts | Deprecated repo seeds with `REPLACED_BY` edges |
| platform-features.ts | OIE and Classic feature seeds |
| behavioral-facts.ts | Seeded incompatibility and platform facts |
| crawl-targets.ts | Default crawl target URLs |

## Called By

- `repo-tiers.ts` → called by `sync.ts` at sync start
- `auth-types.ts`, `deprecated-repos.ts`, `behavioral-facts.ts` → called by `indexer.ts` during Tier 1

## Adding New Seeds

1. Add data to the appropriate file
2. Use `INSERT OR IGNORE` / `INSERT OR REPLACE` for idempotency
3. All repos must have a tier assignment in `repo-tiers.ts` before sync will include them
4. **Cognitive patterns over gotchas.** Seeds must encode general reasoning principles, not platform-specific resolution paths. If the fact is specific to one feature or one expression context, it belongs in the docs the graph already indexes — not in a hard-coded seed. Ask: "Would this help with a *different* feature that has the same structural problem?" If no, don't seed it.
