# Documentation

This directory is the canonical documentation set for the project.

- [Setup](setup.md): installation, host profiles, config, and first-run behavior.
- [Architecture](architecture.md): core runtime, indexing pipeline, data model, and host layering.
- [MCP Surface](mcp-surface.md): tools, resources, prompts, output modes, and runtime behavior.
- [Operations](operations.md): CLI reference, scheduling, state files, analytics, cleanup, and uninstall.
- [Debugging](debugging.md): common failure modes and the shortest recovery paths.
- [Development](development.md): repository map, local workflow, and where to change what.

Runtime assets are intentionally not duplicated here. Files such as `CLAUDE.md`, `commands/`, `agents/`, `.claude/`, and `hosts/claude/skills/` are loaded by host tooling and remain part of the product surface, not the human documentation set.

`docs/local/` is reserved for private scratch notes and is gitignored.
