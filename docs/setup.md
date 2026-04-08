# Setup

## Requirements

- Bun for running the CLI and server.
- Git for cloning and syncing the seeded Okta repositories.
- Claude CLI only when installing the `claude` or `all` host profile.
- Anthropic credentials or a supported proxy if you want semantic indexing and summarization.

Setup does not hard-fail on missing Anthropic credentials. It warns and prints the supported configuration paths because structural indexing can still proceed later, but semantic stages need credentials.

## First Run

```bash
bun install
bun src/cli.ts setup --host claude
```

Replace `claude` with `codex`, `generic`, or `all` as needed.

## What `setup` Does

When you run `oktanaut setup`, the current implementation in `src/setup.ts` does the following:

1. Cleans up older Claude-specific artifacts when the selected host includes Claude integration.
2. Checks prerequisites for the chosen host profile.
3. Writes `OKTANAUT_DIR` into your shell profile when the shell is supported.
4. Checks whether Anthropic credentials or a proxy are already configured.
5. Creates `~/.oktanaut/samples`.
6. Clones the seeded Okta repository list into that directory.
7. Prompts for analytics logging.
8. Writes `~/.oktanaut.json`.
9. Runs `bun link` so `oktanaut` is available on the shell path.
10. Activates the MCP integration surface for the selected host.
11. For Claude: installs `~/.claude/CLAUDE.md` and project-local hooks in `.claude/settings.local.json`.
12. Offers a semantic index build.
13. Offers scheduled sync and crawl jobs.

## Host Profiles

| Profile | Intended client | Wrapper | Output mode | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `claude` | Claude Code | `src/server-claude.ts` | `pretty` | Uses repo `.mcp.json`, loads Claude-only resources, installs Claude hooks |
| `codex` | Codex MCP client | `src/server-codex.ts` | `json` | Core MCP surface only |
| `generic` | Any stdio MCP client | `src/server-generic.ts` | `json` | Core MCP surface only |
| `all` | Mixed local usage | all wrappers | wrapper-controlled | Base config is written as `generic/json`; the wrappers override profile and output at runtime |

For Claude, the project-level `.mcp.json` is the expected connection point. Setup removes older user-scope Claude registrations instead of adding new ones.

For Codex and generic clients, setup does not write client-specific config files. The supported contract is the wrapper command:

```bash
bun src/server-codex.ts
bun src/server-generic.ts
```

## Files Setup Writes

| Path | Purpose |
| :--- | :--- |
| `~/.oktanaut.json` | Main config file |
| `~/.oktanaut/oktanaut.db` | SQLite graph database |
| `~/.oktanaut/oktanaut.log` | Local NDJSON query and sync log |
| `~/.oktanaut/samples/` | Cloned Okta repositories |
| `~/.claude/CLAUDE.md` | Claude-only global instructions, only for Claude installs |
| `.claude/settings.local.json` | Claude project hooks, only for Claude installs |

Setup also writes `OKTANAUT_DIR` to `.zshrc`, `.bashrc`, or fish config when possible.

## Config Resolution

`loadConfig()` resolves configuration in this order:

1. `OKTANAUT_CONFIG_PATH`
2. `OKTANAUT_SAMPLES_DIR`
3. `~/.oktanaut.json`

If none of those exist, the server and CLI commands that need config fail with `Config not found. Run \`oktanaut setup\``.

## Setup-Generated Config

The config written by `setup` is intentionally small:

- `samplesDir`
- `dbPath`
- `logPath`
- one OpenAPI spec: `management-minimal.yaml`
- `allowedFetchDomains` set to `*.okta.com` and `github.com/okta/*`
- `clientProfile`
- `outputMode`
- `analyticsEnabled`

`setup` does not store API credentials in the config file.

## Common Environment Variables

| Variable | Purpose |
| :--- | :--- |
| `ANTHROPIC_API_KEY` | Direct Anthropic API key |
| `ANTHROPIC_AUTH_TOKEN` | Bearer token for Anthropic-compatible proxy usage |
| `ANTHROPIC_BASE_URL` | Base URL for Anthropic-compatible proxy usage |
| `OKTANAUT_CLIENT_PROFILE` | Runtime profile override |
| `OKTANAUT_OUTPUT_MODE` | Runtime output override |
| `OKTANAUT_ENFORCER_MODE` | `block`, `audit`, or `off` |
| `OKTANAUT_ANALYTICS_ENABLED` | Disable local query logging when set to `false` |
| `OKTANAUT_AUTO_SYNC` | Disable background refresh when set to `false` |
| `OKTANAUT_AUTO_REPAIR` | Disable startup integrity repair when set to `false` |
| `OKTANAUT_REFRESH_SDK` | Override SDK refresh threshold in milliseconds |
| `OKTANAUT_REFRESH_OPENAPI` | Override OpenAPI refresh threshold in milliseconds |
| `OKTANAUT_REFRESH_CRAWL` | Override crawl refresh threshold in milliseconds |
| `OKTANAUT_REFRESH_SUMMARIES` | Override summary refresh threshold in milliseconds |

For the full set of config and environment knobs, see `src/config.ts`.

## Credentials and Proxy Options

There are three supported ways to satisfy semantic indexing and other LLM-backed work:

1. Set `ANTHROPIC_API_KEY` directly.
2. Set `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL` for an Anthropic-compatible proxy.
3. Persist the base URL in `~/.oktanaut.json` with `llmBaseUrl`, and keep the auth token in the environment.

`llmBaseUrl` is validated before use:

- it must be HTTPS
- loopback and private-network addresses are rejected

`setup` never writes credentials into the config file.

## After Setup

Use these checks first:

```bash
oktanaut status
oktanaut index --semantic
```

If you only want to clean up Claude artifacts later, use `oktanaut cleanup`. If you want to remove the integration entirely, use `oktanaut uninstall`.
