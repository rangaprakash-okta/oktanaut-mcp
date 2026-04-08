# parsers/ — Tier 1 Structural Indexing

Regex and AST-based parsers that extract nodes, edges, and chunks from cloned Okta repos. Tier 1 has no LLM calls.

## Files

| File | Purpose | Produces |
|---|---|---|
| repo.ts | Recursive repo walker that scans files and creates FTS chunks | `nodes`, `chunks_fts` |
| edge-detector.ts | Detects API call patterns across supported languages and Terraform | `edges` |
| changelog.ts | Parses changelogs for breaking changes, PR refs, and version edges | `nodes`, `edges` |
| openapi.ts | Parses OpenAPI specs into endpoint nodes | `nodes` |
| tf-schema-parser.ts | Parses Terraform docs into `tf_field` nodes | `nodes` |
| tf-doc-linker.ts | Links Terraform examples to documentation files | `edges` |
| help-doc-linker.ts | Links help docs to graph nodes via content matching | `edges` |
| sample-linker.ts | Links sample files to SDK method nodes | `edges` |
| stub-reconciler.ts | Resolves incomplete edge data through stub reconciliation | `edges` |
| parity.ts | Detects API and SDK or Terraform parity gaps | `edges` |

## Shared Constants

- `SKIP_DIRS` and `MAX_FILE_SIZE` imported from `config.ts` — not defined locally
- `MAX_CHUNK_SIZE` (3000 chars) from config.ts — sized for AST-aware semantic chunks

## Called By

`indexer.ts` orchestrates all parsers in sequence: repo → openapi → changelog → edge-detector → tf-schema → tf-doc-linker → parity.

## Note on Regex

Edge detection uses regex. Known false positive risk on debug strings and comments.
