---
paths:
  - "**/*.test.ts"
  - "tests/**/*"
---

# Test Isolation Rules

Tests must not read or write `~/.oktanaut.json`. A crashed or interrupted test corrupts the production config.

| Rule | How |
|------|-----|
| **Use `OKTANAUT_CONFIG_PATH` env var** | Write test config to a temp file inside `TEST_DIR`, set `process.env.OKTANAUT_CONFIG_PATH` to point to it. `loadConfig()` reads this first. |
| **Restore env vars in `afterEach`/`afterAll`** | Save and restore both `OKTANAUT_CONFIG_PATH` and `OKTANAUT_SAMPLES_DIR`. |
| **Exception: `writeConfig()` tests** | `setup.ts:writeConfig()` writes to `~/.oktanaut.json` by design. Its test may save/restore the real config, but no other test may. |
| **main = production** | The real `~/.oktanaut.json` points to the 600MB production DB. Corrupting it breaks the live MCP server. |
