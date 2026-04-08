# MCP Surface

## Transport and Profiles

Oktanaut runs as a stdio MCP server.

Wrapper entrypoints:

- `bun src/server-claude.ts`
- `bun src/server-codex.ts`
- `bun src/server-generic.ts`

`src/server.ts` also exists, but the wrappers are the intended public entrypoints because they pin the runtime profile and output mode.

## Tools

The current tool set is defined in `src/tool-registry.ts`.

| Tool | Purpose | Notes |
| :--- | :--- | :--- |
| `session_start` | Return health, freshness, and coverage | Also triggers background refresh checks |
| `search` | Search the graph for SDK methods, endpoints, docs, Terraform nodes, and samples | Classifier-assisted reranking when available |
| `traverse` | Walk graph relationships from a node | Direction, depth, and relationship filters supported |
| `check_parity` | Compare API, SDK, and Terraform coverage | Surfaces parity gaps |
| `fetch_article` | Fetch and cache allowlisted web content or source files | This is the explicit network tool |
| `get_breaking_changes` | Query breaking changes and migration edges | Reads BREAKS and REPLACED_BY relationships |

## Resources

Core resources are exposed to every profile:

- `oktanaut://index-status`
- `oktanaut://components`
- `oktanaut://coverage-manifest`
- `oktanaut://gap-analysis`

Claude adds extra answer-layer resources:

- `oktanaut://okta-answer-contract`
- `oktanaut://guide`
- `oktanaut://skill/enforcer`
- `oktanaut://skill/corroboration`
- `oktanaut://skill/investigation`
- `oktanaut://skill/presentation`
- `oktanaut://skill/error-handling`
- `oktanaut://skill/edge-cases`
- `oktanaut://skill/debug-mode`
- `oktanaut://skill/build-mode`
- `oktanaut://skill/implementation-review`

In practice, that means Claude exposes 15 resources total and Codex/generic expose 4.

## Prompts

Prompt definitions live in `src/mcp-contract.ts`.

- `explain-error`
- `compare-sdks`
- `migration-guide`
- `terraform-check`
- `build-implementation`
- `compare-behavior`

These are part of the MCP surface. The similarly named files under `commands/` are host assets, not the canonical prompt definitions.

## Output Modes

There are two output modes:

- `pretty`: formatted text, used by the Claude wrapper
- `json`: structured response envelopes, used by Codex and generic wrappers

`src/tool-call-handler.ts` applies the same execution and enforcer path in both modes. The only difference is the returned presentation layer.

## Readiness and Refresh Behavior

Server startup includes config load, DB migration, enforcer rule seeding, readiness tracking, and optional startup repair.

While the server is not ready:

- `session_start` is allowed
- other tools return a loading envelope

Background freshness checks are only started from `session_start`.

## Network Behavior

The intended behavior is:

- `search`, `traverse`, `check_parity`, and `get_breaking_changes` run against local state
- `fetch_article` performs allowlisted network fetches
- background refresh tasks can perform sync, OpenAPI refresh, crawl, and summarization after `session_start`

Allowed fetch domains are validated against a hardcoded superset in `src/config.ts`.

## Trust and Validation

Every non-`session_start` tool result can be validated by the enforcer:

- `block`: validation failures block the result
- `audit`: validation failures are logged but returned
- `off`: validation disabled

Outside development and test, non-blocking modes require `OKTANAUT_ALLOW_UNSAFE_ENFORCER_MODE=true`.
