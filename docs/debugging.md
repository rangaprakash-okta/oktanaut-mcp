# Debugging

## Start With the Shortest Checks

```bash
oktanaut status
```

Then inspect:

- `~/.oktanaut.json`
- `~/.oktanaut/oktanaut.log`
- `.mcp.json` for Claude projects

## `Config not found. Run \`oktanaut setup\``

This means `loadConfig()` could not resolve config from:

1. `OKTANAUT_CONFIG_PATH`
2. `OKTANAUT_SAMPLES_DIR`
3. `~/.oktanaut.json`

Fix by rerunning setup or pointing `OKTANAUT_CONFIG_PATH` at a valid config file.

## MCP Client Cannot Connect

Check the wrapper command first:

- Claude Code: project `.mcp.json` should point at `bun src/server-claude.ts`
- Codex: client should launch `bun src/server-codex.ts`
- Generic: client should launch `bun src/server-generic.ts`

If you changed host profiles recently, rerun `oktanaut setup --host <profile>`.

## Server Returns a Loading Envelope

This means the server is still in startup readiness delay or repair.

What to do:

- call `session_start` first
- wait for startup to finish
- check `oktanaut status`

Non-`session_start` tools intentionally defer while the server is not ready.

## Results Feel Stale or Incomplete

Run the smallest recovery step that fits the problem:

```bash
oktanaut sync
oktanaut crawl
oktanaut index --semantic
```

If you want a full rebuild of graph data:

```bash
oktanaut index --reset -y
```

If a repo has the wrong sync cadence, inspect and adjust tiers:

```bash
oktanaut tiers -v
oktanaut tiers set <repo> active
```

## Semantic Stages or Model Resolution Fail

Check credentials and proxy settings:

- `ANTHROPIC_API_KEY`
- `ANTHROPIC_AUTH_TOKEN`
- `ANTHROPIC_BASE_URL`
- `llmBaseUrl` in `~/.oktanaut.json`

Model discovery falls back, but semantic indexing still needs valid credentials or proxy auth.

## Claude-Specific Artifacts Are Wrong

Use:

```bash
oktanaut cleanup
oktanaut setup --host claude
```

`cleanup` is the smallest fix when Claude hooks or Claude-specific instructions drift.

## Full Removal

To remove the integration surface:

```bash
oktanaut uninstall -y
```

That leaves `~/.oktanaut/` in place. Remove it manually only if you also want to delete the DB and cloned repos.
