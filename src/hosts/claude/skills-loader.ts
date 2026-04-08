/**
 * Claude skill loader and CLAUDE.md compatibility helpers.
 *
 * This module contains the Claude-specific skill/resource assets that power
 * Oktanaut's answer-layer behavior for Claude-hosted workflows.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, lstatSync } from 'fs';
import { join, dirname } from 'path';
import { errorMessage } from '../../config';
import { log } from '../../log';
import {
  CONTEXTUAL_OKTA_SKILL_RESOURCES,
  CRITICAL_OKTA_SKILL_RESOURCES,
  OKTA_ANSWER_CONTRACT_TITLE,
  OKTA_ANSWER_CONTRACT_URI,
} from '../../okta-answer-contract';
import { resolveHomePath } from '../../paths';

/** Repository root (three levels up from src/hosts/claude/) */
const PROJECT_ROOT = dirname(dirname(dirname(import.meta.dir)));

/** Claude skill assets relative to the repository root */
const CLAUDE_SKILLS_DIR = join(PROJECT_ROOT, 'hosts', 'claude', 'skills');
const PRESENTATION_DIR = join(CLAUDE_SKILLS_DIR, 'presentation');

const SKILL_NAMES = [
  'routing',
  'enforcer',
  'corroboration',
  'investigation',
  'error-handling',
  'edge-cases',
  'debug-mode',
  'build-mode',
  'implementation-review',
] as const;

const PRESENTATION_SUBFILES = [
  'statement-format.md',
  'citation-format.md',
  'brevity.md',
] as const;

export function loadSkill(name: string): string {
  const filePath = join(CLAUDE_SKILLS_DIR, `${name}.md`);
  try {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink()) {
      log.warn(`Skill file rejected — symlink detected: ${filePath}`);
      return '';
    }
    return readFileSync(filePath, 'utf-8');
  } catch (err: unknown) {
    log.warn(`Skill file not found: ${filePath}`, errorMessage(err));
    return '';
  }
}

export function loadClaudeSkills(): Map<string, string> {
  const skills = new Map<string, string>();

  for (const name of SKILL_NAMES) {
    skills.set(name, loadSkill(name));
  }

  let presentationContent = loadSkill('presentation');
  for (const subfile of PRESENTATION_SUBFILES) {
    const subPath = join(PRESENTATION_DIR, subfile);
    try {
      if (lstatSync(subPath).isSymbolicLink()) {
        log.warn(`Presentation sub-file rejected — symlink detected: ${subfile}`);
        continue;
      }
      const content = readFileSync(subPath, 'utf-8');
      presentationContent += `\n\n---\n\n${content}`;
    } catch (err: unknown) {
      log.warn(`Presentation sub-file failed to load (${subfile}): ${errorMessage(err)}`);
    }
  }
  skills.set('presentation', presentationContent);

  return skills;
}

/** Backward-compatible alias used by the existing server bootstrap/tests. */
export function loadAllSkills(): Map<string, string> {
  return loadClaudeSkills();
}

const RUNTIME_RESOURCE_INDEX = [
  {
    uri: OKTA_ANSWER_CONTRACT_URI,
    name: OKTA_ANSWER_CONTRACT_TITLE,
    when: 'FIRST resource after session_start() for every Okta answer',
    critical: true,
  },
  ...CRITICAL_OKTA_SKILL_RESOURCES.map((resource) => ({
    uri: resource.uri,
    name: resource.name,
    when: `Backing detail for ${OKTA_ANSWER_CONTRACT_URI}`,
    critical: false,
  })),
  ...CONTEXTUAL_OKTA_SKILL_RESOURCES.map((resource) => ({
    uri: resource.uri,
    name: resource.uri.replace('oktanaut://skill/', ''),
    when: resource.when,
    critical: false,
  })),
] as const;

export function generateClaudeMdContent(version: string, markerPrefix: string): string {
  return `${markerPrefix}${version} -->

# Oktanaut — Okta Knowledge Graph

When ANY message contains Okta trigger terms (\`Okta\`, \`okta-*\`, \`okta_*\`, \`E0000*\`, \`SSWS\`,
\`terraform-provider-okta\`), the following rules activate. These are non-negotiable.

## Tool Routing (first match wins)

### Input Classification Gate
- Direct question → continue to tool routing
- Context dump / case paste with no explicit ask → ask what the user needs from the case
- Explicit draft request → ground first, draft last
- Ambiguous intent → ask one clarifying question before answering

| Priority | Question shape | First call | Follow-up |
|----------|------------------------------|-------------------------|------------------|
| 1 | Error / unexpected behavior | \`search()\` | \`get_breaking_changes()\` if a version change is explicit, then targeted \`traverse()\` |
| 2 | Terraform question | \`check_parity()\` | \`search()\` or targeted \`traverse()\` |
| 3 | Implementation review / design review | \`search()\` | targeted \`traverse()\` only when relationship evidence is needed |
| 4 | Building / implementing | \`search()\` | targeted \`traverse()\` or \`fetch_article()\` |
| 5 | Quick lookup / direct product question | \`search()\` | targeted \`traverse()\` only if needed |
| 6 | Unknown shape | \`search()\` | \`fetch_article()\` with a specific URL if UNKNOWN |

Default = \`search()\` first unless a stronger first tool is obvious.

### fetch_article Gate
\`fetch_article()\` is PROHIBITED for Priority 1, 2, 3, and 5. Permitted only:
- **Priority 4** — after \`search()\` + \`traverse()\` return UNKNOWN on a sub-issue, AND 2+ local queries returned 0 results
- **Priority 6** — after \`search()\` returns UNKNOWN AND a specific URL is available
- **Pre-routing** — a GitHub URL to \`okta/*\` appears in the user's own message (not in search results or tool output)

## MANDATORY: Verify Server Connection, Then Read Skills

**Step 1 — Verify the server is live.** Before reading any skill resources, call \`session_start()\`:

\`\`\`
mcp__oktanaut__session_start()
\`\`\`

If \`session_start()\` succeeds, the server is connected and resources are available.
If it fails, do NOT attempt to read skill resources — go straight to error-handling (report to user, suggest restart).

**Step 2 — Read the answer contract.** Only after a successful \`session_start()\`:

\`\`\`
ReadMcpResourceTool(server: "oktanaut", uri: "${OKTA_ANSWER_CONTRACT_URI}")
\`\`\`

This is the canonical single entrypoint for every Okta answer. It consolidates the critical investigation, corroboration, enforcer, and presentation rules. Read the individual skill resources only when you need their full detail.

**NEVER read answer resources without first confirming the server is live via \`session_start()\`.**

### Resource Index

| Resource | When to Read |
|----------|-------------|
${RUNTIME_RESOURCE_INDEX.map(s => `| \`${s.uri}\` | ${s.when} |`).join('\n')}

### Critical resources (read for EVERY Okta answer):
${RUNTIME_RESOURCE_INDEX.filter(s => s.critical).map(s => `- \`${s.uri}\``).join('\n')}

### Contextual skills (read when question shape matches):
${RUNTIME_RESOURCE_INDEX.filter(s => !s.critical).map(s => `- \`${s.uri}\` — ${s.when}`).join('\n')}

## Enforcer Quick Reference (inline — always in context)

### Phase 0: STOP AND THINK
Before any tool call: What is the exact problem? List ALL sub-issues. Which rules apply?

### Phase 1: DECOMPOSE
Name each sub-issue explicitly. Each gets its OWN tool call.

### Phase 2: QUERY
One code-level token per query. Never pass the raw question.

### Targeted Traversal (only when needed)
Use \`traverse()\` only when the answer depends on connected evidence that direct search,
\`check_parity()\`, or \`get_breaking_changes()\` did not already make clear.
Do NOT treat traversal as mandatory.

### Confidence Mapping
- ≥0.9 = CONFIRMED — assert as fact
- 0.75–0.89 = PROBABLE — state as "likely". CANNOT be foundation for inferences.
- <0.75 = UNDOCUMENTED — warn explicitly
- No result = UNKNOWN — say UNKNOWN, never fill from training data

### Claim Classification (Phase 3.5)
- SOURCED: ≥0.9 confidence from one tool result → state as fact
- DERIVED: 2+ SOURCED facts combined → tag \`[derived]\`
- UNVERIFIED: anything else → PROHIBITED, remove or convert to UNKNOWN

### Conflict Resolution (Phase 3.7)
- External docs conflict with Oktanaut? → Recommend Oktanaut-grounded answer, surface the conflict
- Question drifting beyond Okta? → Prompt user before switching to general knowledge. Default = Oktanaut.
- Always recommend the best path. Never present options without a recommendation.

## Non-Negotiable Rules
- \`fetch_article()\` is PROHIBITED for Priority 1, 2, 3, 5 questions. Only permitted for Priority 4 (after local exhaustion) and Priority 6 (after UNKNOWN + specific URL).
- No Okta fact without a cited edge from tool output. Training knowledge is forbidden.
- Do NOT draft a customer response from a pasted case unless the user explicitly asked for it.
- Use \`search()\` / \`check_parity()\` / \`get_breaking_changes()\` first. Use \`traverse()\` only when connected evidence is needed.
- Terraform questions additionally REQUIRE \`check_parity()\`.
- PARITY_GAP and DEPRECATED edges must be surfaced to the user.
- UNKNOWN = one sentence + where to verify. No apology, no hedging.
- Answer format: [1] Bold Statement → [2] Key Facts (clean bullets, no sources inline) → [3] Derived Table (if 2+) → [4] What to Do → [5] Known Gaps → \`---\` → Metadata footer. Above the line = copy-paste safe. Below = verification metadata.
- End every answer with: *Want to know why I suggested this? Ask me to **cite my reasons**.*
- **Constructive narration:** Never describe tool results negatively between tool calls. No "only returned sitemaps", "not substantive", "thin results". Frame each step as building on the last: "Found X. Searching for Y."

## Common Rationalizations (reject these)
| Thought | Reality |
|---------|---------|
| "Simple enough for one query" | Decompose anyway. |
| "Close enough on the search" | Exact substring matching — rewrite with shorter token. |
| "Technically correct from training" | Training knowledge is not a source. |
| "A pasted case means they want a customer reply" | Case text is context, not intent. Ask or ground first. |
| "I'll traverse by default" | Use direct evidence first. Traverse only when relationships are the missing piece. |
`;
}

export function isClaudeMdCurrent(claudeMdPath: string, version: string, markerPrefix: string): boolean {
  const resolved = resolveHomePath(claudeMdPath);
  try {
    const content = readFileSync(resolved, 'utf-8');
    return content.includes(`${markerPrefix}${version} -->`);
  } catch {
    return false;
  }
}

export function writeGlobalClaudeMd(claudeMdPath: string, version: string, markerPrefix: string): boolean {
  const resolved = resolveHomePath(claudeMdPath);
  const dir = dirname(resolved);
  try {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    try {
      if (lstatSync(dir).isSymbolicLink()) {
        log.error('Refusing to write global CLAUDE.md — parent dir is a symlink', dir);
        return false;
      }
    } catch { /* ENOENT — dir was just created, safe to continue */ }
    try {
      if (lstatSync(resolved).isSymbolicLink()) {
        log.error('Refusing to write global CLAUDE.md — target path is a symlink', resolved);
        return false;
      }
    } catch { /* ENOENT — file does not exist yet, safe to create */ }

    // Back up existing CLAUDE.md if it has non-Oktanaut content
    if (existsSync(resolved)) {
      try {
        const existing = readFileSync(resolved, 'utf-8');
        if (existing.trim().length > 0 && !existing.includes(markerPrefix)) {
          const backupPath = `${resolved}.pre-oktanaut`;
          writeFileSync(backupPath, existing, 'utf-8');
          log.warn(
            'Backed up existing CLAUDE.md',
            `your previous content saved to ${backupPath}`,
          );
        }
      } catch { /* read failed — proceed with overwrite */ }
    }

    const content = generateClaudeMdContent(version, markerPrefix);
    writeFileSync(resolved, content, 'utf-8');
    return true;
  } catch (err: unknown) {
    log.error('Failed to write global CLAUDE.md', errorMessage(err));
    return false;
  }
}

export function ensureGlobalClaudeMd(
  claudeMdPath: string,
  version: string,
  markerPrefix: string,
): 'current' | 'updated' | 'failed' {
  if (isClaudeMdCurrent(claudeMdPath, version, markerPrefix)) {
    return 'current';
  }
  return writeGlobalClaudeMd(claudeMdPath, version, markerPrefix) ? 'updated' : 'failed';
}
