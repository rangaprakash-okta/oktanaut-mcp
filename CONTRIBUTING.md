# Contributing to Oktanaut

## Setup

```bash
git clone https://github.com/rangaprakash-okta/oktanaut-mcp.git
cd oktanaut-mcp
bun install
cp .env.example .env
# Set ANTHROPIC_API_KEY in .env
```

## Development

```bash
bun x tsc --noEmit    # Type check
bun test              # Run tests
```

## Pull Requests

1. Fork the repo and create a branch from `main`.
2. Add tests for new behavior.
3. Ensure `bun test` and `bun x tsc --noEmit` pass.
4. Keep PRs focused -- one feature or fix per PR.

## Code Style

- Constants in `src/config.ts`, not hardcoded
- `err: unknown` in all catch blocks
- No `.js` extensions in imports
- Inline comments only for non-obvious logic

## Reporting Issues

Open a GitHub issue with:
- Steps to reproduce
- Expected vs actual behavior
- `oktanaut status` output if relevant
