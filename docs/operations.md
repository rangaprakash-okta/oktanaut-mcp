# Operations

## Core Commands

| Command | When to use it |
| :--- | :--- |
| `oktanaut setup --host <profile>` | First-time install or host profile change |
| `oktanaut index` | Rebuild the structural graph only |
| `oktanaut index --semantic` | Full rebuild including summarization and README extraction |
| `oktanaut index --semantic-only` | Re-run semantic stages after a structural build |
| `oktanaut index --reset -y` | Drop graph data and rebuild from scratch |
| `oktanaut index --repo <name>` | Re-index a single repo |
| `oktanaut sync` | Pull and re-index due repos using tier filtering |
| `oktanaut sync --all` | Pull and re-index all repos |
| `oktanaut crawl` | Refresh allowlisted web content |
| `oktanaut crawl --promote` | Refresh web content and promote pending crawl candidates |
| `oktanaut status` | Inspect graph health, freshness, coverage, and recent query activity |
| `oktanaut analytics` | Inspect local usage metrics from the query log |
| `oktanaut analytics --json` | Machine-readable analytics output |
| `oktanaut coverage` | Run discovery and show gap analysis |
| `oktanaut coverage --json` | Machine-readable coverage output |
| `oktanaut tiers` | Show current sync tier summary |
| `oktanaut tiers -v` | Show all repos grouped by tier |
| `oktanaut tiers set <repo> <tier>` | Override a repo tier |
| `oktanaut cleanup` | Remove Claude workspace artifacts only |
| `oktanaut uninstall -y` | Remove integration, schedules, config, and CLI link |

## Indexing Modes

`index` supports three useful modes:

- structural only: `oktanaut index`
- full rebuild: `oktanaut index --semantic`
- semantic-only rerun: `oktanaut index --semantic-only`

The full semantic path is what `setup` offers by default.

## Scheduling

If you accept scheduled jobs during setup:

- macOS installs launchd jobs
- Linux installs cron entries

Current schedule:

- sync: daily at `02:00`
- crawl: weekly on Sunday at `03:00`

When launchd scheduling is enabled, these files are written:

- `~/Library/LaunchAgents/com.oktanaut.sync.plist`
- `~/Library/LaunchAgents/com.oktanaut.crawl.plist`

When cron scheduling is enabled, setup writes matching `crontab` entries.

## State and Logs

Important paths:

| Path | Purpose |
| :--- | :--- |
| `~/.oktanaut.json` | main config |
| `~/.oktanaut/oktanaut.db` | SQLite graph |
| `~/.oktanaut/oktanaut.log` | local NDJSON query and sync log |
| `~/.oktanaut/samples/` | cloned repositories |
| `~/.oktanaut/sync.lock` | index and sync lock |
| `~/.oktanaut/crawl.lock` | crawl lock |
| `~/.oktanaut/sync.log` | scheduled sync stdout, when scheduling is enabled |
| `~/.oktanaut/sync-error.log` | scheduled sync stderr on macOS |
| `~/.oktanaut/crawl.log` | scheduled crawl stdout, when scheduling is enabled |
| `~/.oktanaut/crawl-error.log` | scheduled crawl stderr on macOS |

## Analytics

Analytics are local-only. They read the NDJSON log at `logPath`.

Useful commands:

```bash
oktanaut analytics
oktanaut analytics --days 30
oktanaut analytics --json
```

Set `OKTANAUT_ANALYTICS_ENABLED=false` or disable analytics during setup if you do not want query logging.

## Coverage and Tiering

Coverage and tiering are operational controls, not user-facing answer features.

Use:

```bash
oktanaut coverage
oktanaut tiers
oktanaut tiers -v
oktanaut tiers set <repo> active
```

Tier values are:

- `active`
- `moderate`
- `low`
- `frozen`

## Cleanup vs Uninstall

`oktanaut cleanup` only removes Claude workspace artifacts such as hooks and skill delivery files. It does not remove the database, config, schedules, or CLI link.

`oktanaut uninstall` removes:

- Claude hooks and skill delivery files
- Claude MCP registration when present
- launchd or cron schedules
- the linked CLI
- `~/.oktanaut.json`

`oktanaut uninstall` intentionally does not delete `~/.oktanaut/`. Delete that directory manually if you also want to remove the database and cloned repos.
