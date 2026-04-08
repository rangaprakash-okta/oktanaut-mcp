<!-- Keywords: Okta, SDK, MCP server, Claude Code, Codex, Terraform, knowledge graph, API docs -->

# Oktanaut

Oktanaut is a host-aware MCP server for Okta development. It builds a local SQLite knowledge graph from cloned Okta repositories, configured OpenAPI specs, changelogs, docs, Terraform schemas, and seeded reference data, then serves grounded read-only tools over stdio.

The core server is host-neutral. Claude Code gets extra guide and skill resources through the Claude wrapper; Codex and generic MCP clients use the same core runtime with JSON-first output.

## What It Does

- Clones the seeded Okta repo set into `~/.oktanaut/samples`.
- Builds a graph-backed SQLite index in `~/.oktanaut/oktanaut.db`.
- Exposes 6 MCP tools, 4 core resources, and 6 prompts.
- Uses an enforcer to validate tool results before they are returned.
- Supports `claude`, `codex`, `generic`, and `all` setup profiles.
- Provides CLI workflows for setup, index, sync, crawl, status, analytics, coverage, tiering, cleanup, and uninstall.

## What It Does Not Do

- It is not a hosted service.
- It does not index arbitrary repos by default; setup clones the repo list seeded in `src/seeds/repo-tiers.ts`.
- It does not store API keys in `~/.oktanaut.json`; credentials stay in environment variables.
- Read-only tools do not make tool-local network calls on their own. `fetch_article` is the explicit network tool, and background refresh only starts from `session_start`.

## Quick Start

### Prerequisites

- Bun `>=1.4.0`
- Git
- Anthropic credentials or proxy configuration if you want semantic indexing
- Claude Code CLI only if you are installing the Claude profile

### Install

```bash
bun install

# Copy and edit the env template
cp .env.example .env
# Set ANTHROPIC_API_KEY in .env (required for semantic indexing)

# Full setup (~30 min, ~2GB disk — clones ~100 Okta repos and builds the index)
bun src/cli.ts setup --host claude

# Or: minimal setup (~1 min — creates config and empty database, no repo cloning)
bun src/cli.ts setup --host claude --minimal
# Then populate later: oktanaut sync && oktanaut index
```

Setup writes `~/.oktanaut.json`, creates `~/.oktanaut/`, links the `oktanaut` CLI with `bun link`, offers a semantic index build, and can install scheduled sync and crawl jobs.

**Note for Claude Code users:** Setup writes Oktanaut skills to `~/.claude/CLAUDE.md`. If you have existing global instructions there, they are backed up to `~/.claude/CLAUDE.md.pre-oktanaut`.

### Verify

```bash
oktanaut status
oktanaut index --semantic
```

Claude Code uses the repo's `.mcp.json` and launches `bun src/server-claude.ts`. Codex clients should point their MCP config at `bun src/server-codex.ts`. Generic MCP clients should point at `bun src/server-generic.ts`.

## Host Profiles

| Profile | Wrapper | Default output | Extra behavior |
| :--- | :--- | :--- | :--- |
| `claude` | `bun src/server-claude.ts` | `pretty` | Uses project `.mcp.json`, installs Claude hooks, and writes `~/.claude/CLAUDE.md` |
| `codex` | `bun src/server-codex.ts` | `json` | Core MCP surface only |
| `generic` | `bun src/server-generic.ts` | `json` | Core MCP surface only |
| `all` | all wrappers available | base config defaults to `generic/json` | Installs Claude extras and leaves Codex/generic wrappers available |

## CLI

| Command | What it does |
| :--- | :--- |
| `oktanaut setup --host <profile>` | Bootstrap local state and host integration |
| `oktanaut index` | Rebuild the structural index |
| `oktanaut index --semantic` | Rebuild the index and run semantic stages |
| `oktanaut index --semantic-only` | Re-run summarization and README extraction only |
| `oktanaut sync` | Pull and re-index due repos |
| `oktanaut crawl` | Refresh allowlisted web content |
| `oktanaut status` | Show graph health, freshness, and coverage |
| `oktanaut analytics` | Read local query metrics from the log |
| `oktanaut coverage` | Run discovery and gap analysis |
| `oktanaut tiers` | Inspect or override repo sync tiers |
| `oktanaut cleanup` | Remove Claude workspace artifacts only |
| `oktanaut uninstall` | Remove integration, schedules, config, and CLI link |

## Documentation

Canonical project docs now live under [`docs/`](docs/README.md).

- [Setup](docs/setup.md)
- [Architecture](docs/architecture.md)
- [MCP surface](docs/mcp-surface.md)
- [Operations](docs/operations.md)
- [Debugging](docs/debugging.md)
- [Development](docs/development.md)

## Development

```bash
bun x tsc --noEmit
bun test
```

The core runtime lives in `src/`. Claude-specific host adapters live in `src/hosts/claude/` and `hosts/claude/`. Runtime prompt assets such as `CLAUDE.md`, `commands/`, and `agents/` stay where clients expect them; the human-maintained project docs are the files under `docs/`.
