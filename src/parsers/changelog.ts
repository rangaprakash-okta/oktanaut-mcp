import { readdirSync, lstatSync, readFileSync } from 'fs';
import { join, basename } from 'path';
import semver from 'semver';
import { DB, type Edge } from '../db';
import { CHANGELOG_BREAKING_CONFIDENCE, errorMessage } from '../config';
import { log } from '../log';

// ============================================================================
// Types
// ============================================================================

export interface ChangelogParserResult {
  edgesAdded: number;
  reposProcessed: number;
  prNodesAdded: number;
}

interface ParsedBreakingChange {
  version: string;
  line: string;
  type: 'breaks' | 'replaced_by';
  target: string;
  replacement?: string;
}

interface ParsedPRReference {
  prNumber: number;
  url: string;
  version: string;
  line: string;
  fixesIssues: number[];  // issue numbers from "Fixes #N" / "Closes #N"
}

interface ChangelogApplyResult {
  edgesAdded: number;
  prNodesAdded: number;
  success: boolean;
}

// ============================================================================
// Parser Implementation
// ============================================================================

/**
 * Normalize version string to semver format
 * Only coerce numeric semver versions; date-based versions pass through as-is
 */
function normalizeVersion(version: string): string {
  const isSemver = /^\d+\.\d+/.test(version);
  if (!isSemver) return version;
  return `v${semver.valid(semver.coerce(version)) ?? version}`;
}

/**
 * Extract version from version header line
 * Matches patterns like:
 * - ## 3.0.0
 * - ## [3.0.0]
 * - ### v3.0.0
 * - ## 2024-01-15
 */
export function extractVersion(line: string): string | null {
  // Match: ## or ### followed by optional whitespace and version patterns
  const versionMatch = line.match(
    /^#{1,3}\s+(?:v?(\d+\.\d+[\.\d]*)|(\d{4}-\d{2}-\d{2})|\[(\d+\.\d+[\.\d]*)\])/
  );

  if (!versionMatch) return null;

  const raw = versionMatch[1] || versionMatch[2] || versionMatch[3] || null;
  if (!raw) return null;

  // Date-based versions pass through as-is
  if (versionMatch[2]) return raw;

  // Normalize via semver: handles pre-releases, partial versions, edge cases
  const cleaned = semver.valid(semver.coerce(raw));
  return cleaned ?? raw;
}

/**
 * Extract identifiers (method/class/function names) from a line
 * Matches: PascalCase, camelCase, CONSTANT_CASE
 */
function extractIdentifiers(line: string): string[] {
  // Match:
  // - PascalCase: starts with uppercase (e.g., BaseClient, User)
  // - camelCase: word with internal capitals (e.g., getUserById)
  // - CONSTANT_CASE: all caps with underscores (e.g., API_KEY)
  // - snake_case: lowercase with underscores (e.g., get_user)
  const identifierPattern = /\b([A-Z][a-zA-Z0-9]*|[a-z]+_[a-zA-Z_0-9]+|[a-z]+[A-Z][a-zA-Z0-9]*)\b/g;
  const matches = line.match(identifierPattern) || [];

  // Return unique identifiers, filter out common noise words
  const noise = new Set(['is', 'be', 'by', 'of', 'in', 'to', 'from', 'use', 'The', 'Use']);
  return [...new Set(matches)].filter((id) => !noise.has(id));
}

/**
 * Parse breaking change patterns from a line
 * Returns 'REPLACED_BY' edge if line matches replacement pattern, else 'BREAKS'
 */
function parseBreakingChangeLine(line: string, version: string): ParsedBreakingChange | null {
  // Skip lines without breaking change indicators (case-insensitive)
  if (!/break|remov|deprecat|replac/i.test(line)) {
    return null;
  }

  // Pattern 1: "X replaced by Y" or "X is replaced by Y"
  const replacedByPattern1 = line.match(/(\w+)\s+(?:is\s+)?replaced\s+by\s+(\w+)/i);
  if (replacedByPattern1) {
    return {
      version,
      line,
      type: 'replaced_by',
      target: replacedByPattern1[1],
      replacement: replacedByPattern1[2],
    };
  }

  // Pattern 2: "use X instead of Y" or "use X instead of Y"
  const replacedByPattern2 = line.match(/use\s+(\w+)\s+instead\s+of\s+(\w+)/i);
  if (replacedByPattern2) {
    return {
      version,
      line,
      type: 'replaced_by',
      target: replacedByPattern2[2],
      replacement: replacedByPattern2[1],
    };
  }

  // Pattern 3: Extract identifiers for generic BREAKS edge
  const identifiers = extractIdentifiers(line);
  if (identifiers.length > 0) {
    return {
      version,
      line,
      type: 'breaks',
      target: identifiers[0],
    };
  }

  return null;
}

/**
 * Extract PR/issue references from a CHANGELOG line.
 * Patterns:
 *   [#2512](https://github.com/okta/.../pull/2512) → PR reference
 *   Fixes #2510 / Closes #2510 → issue reference linked to adjacent PR
 */
export function extractPRReferences(
  line: string,
  version: string,
  repoName: string
): ParsedPRReference[] {
  const results: ParsedPRReference[] = [];

  // Pattern: [#N](https://github.com/okta/.../pull/N) or (#N)(url)
  const prPattern = /\[#(\d+)\]\((https:\/\/github\.com\/okta\/[^)]+\/pull\/\d+)\)/g;
  let match;
  while ((match = prPattern.exec(line)) !== null) {
    const prNumber = parseInt(match[1], 10);
    const url = match[2];

    // Look for "Fixes #N" or "Closes #N" in the same line
    // Create a new regex instance for each PR to reset lastIndex
    const fixesPattern = /(?:fix(?:es)?|close[sd]?|resolve[sd]?)\s+#(\d+)/gi;
    const fixesIssues: number[] = [];
    let fixMatch;
    while ((fixMatch = fixesPattern.exec(line)) !== null) {
      fixesIssues.push(parseInt(fixMatch[1], 10));
    }

    results.push({ prNumber, url, version, line, fixesIssues });
  }

  return results;
}

/**
 * Parse a CHANGELOG file content and extract breaking changes and PR references
 */
function parseChangelog(
  content: string,
  repoName: string
): { breakingChanges: ParsedBreakingChange[]; prReferences: ParsedPRReference[] } {
  const breakingChanges: ParsedBreakingChange[] = [];
  const prReferences: ParsedPRReference[] = [];
  let currentVersion = 'unknown';

  const lines = content.split('\n');

  for (const line of lines) {
    // Try to extract version from header
    const version = extractVersion(line);
    if (version) {
      currentVersion = version;
      continue;
    }

    // Check for breaking change indicators
    const breaking = parseBreakingChangeLine(line, currentVersion);
    if (breaking) {
      breakingChanges.push(breaking);
    }

    // Extract PR/issue references
    const prs = extractPRReferences(line, currentVersion, repoName);
    prReferences.push(...prs);
  }

  return { breakingChanges, prReferences };
}

/**
 * Find CHANGELOG or CHANGELOG.md files in a repo directory (top-level only)
 */
function findChangelogFile(repoDir: string): string | null {
  const changelogNames = ['CHANGELOG.md', 'CHANGELOG', 'changelog.md', 'changelog'];

  for (const name of changelogNames) {
    const fullPath = join(repoDir, name);
    try {
      const stat = lstatSync(fullPath);
      if (stat.isFile() && !stat.isSymbolicLink()) {
        return fullPath;
      }
    } catch {
      // File doesn't exist, try next
      continue;
    }
  }

  return null;
}

function listExistingChangelogNodeIds(db: DB, repoName: string): Set<string> {
  const r = DB.escapeForLike(repoName);
  const rows = db.queryAll<{ id: string }>(
    `SELECT id FROM nodes
     WHERE type = 'breaking_change'
       AND source = 'sdk'
       AND id LIKE ? ESCAPE '\\'
     UNION
     SELECT id FROM nodes
     WHERE type = 'knowledge_article'
       AND source = 'sdk'
       AND (id LIKE ? ESCAPE '\\' OR id LIKE ? ESCAPE '\\')
     UNION
     SELECT id FROM nodes
     WHERE type = 'sdk_method'
       AND source = 'sdk'
       AND id LIKE ? ESCAPE '\\'
       AND id NOT LIKE ? ESCAPE '\\'`,
    [
      `sdk:${r}:%`,
      `pr:${r}:#%`,
      `issue:${r}:#%`,
      `sdk_method:${r}:%`,
      `sdk_method:${r}:%:%`,
    ],
  );

  return new Set(rows.map(row => row.id));
}

function deleteChangelogEdges(db: DB, repoName: string): void {
  const r = DB.escapeForLike(repoName);
  db.execute(
    `DELETE FROM edges
     WHERE source = 'sdk'
       AND relationship IN ('BREAKS', 'REPLACED_BY', 'INCLUDED_IN', 'FIXES')
       AND (
         from_id LIKE ? ESCAPE '\\'
         OR from_id LIKE ? ESCAPE '\\'
         OR (from_id LIKE ? ESCAPE '\\' AND from_id NOT LIKE ? ESCAPE '\\')
         OR to_id LIKE ? ESCAPE '\\'
         OR to_id LIKE ? ESCAPE '\\'
         OR (to_id LIKE ? ESCAPE '\\' AND to_id NOT LIKE ? ESCAPE '\\')
       )`,
    [
      `sdk:${r}:%`,
      `pr:${r}:#%`,
      `sdk_method:${r}:%`,
      `sdk_method:${r}:%:%`,
      `sdk:${r}:%`,
      `issue:${r}:#%`,
      `sdk_method:${r}:%`,
      `sdk_method:${r}:%:%`,
    ],
  );
}

/**
 * Process a single changelog file and atomically replace changelog-owned state.
 */
function processChangelogFile(
  changelogPath: string,
  repoName: string,
  db: DB,
  existingNodeIds: Set<string>,
): ChangelogApplyResult {
  let edgesAdded = 0;
  let prNodesAdded = 0;

  try {
    const content = readFileSync(changelogPath, 'utf-8');
    const { breakingChanges, prReferences } = parseChangelog(content, repoName);
    const seenNodeIds = new Set<string>();
    const replacedChunks = new Set<string>();

    const writeChunk = (nodeId: string, text: string): void => {
      if (!replacedChunks.has(nodeId)) {
        db.clearChunksForNode(nodeId);
        replacedChunks.add(nodeId);
      }
      db.insertChunk(nodeId, text);
    };

    db.transaction(() => {
      deleteChangelogEdges(db, repoName);

      // Process PR/issue references → create nodes, INCLUDED_IN edges, FIXES edges, FTS chunks
      const seenPRs = new Set<number>();
      for (const pr of prReferences) {
        if (pr.version === 'unknown' || seenPRs.has(pr.prNumber)) continue;
        seenPRs.add(pr.prNumber);

        const normalizedVersion = normalizeVersion(pr.version);
        const prNodeId = `pr:${repoName}:#${pr.prNumber}`;
        const versionNodeId = `sdk:${repoName}:${normalizedVersion}`;

        db.upsertNode({
          id: prNodeId,
          type: 'knowledge_article',
          name: `${repoName} PR #${pr.prNumber}`,
          source: 'sdk',
          url: pr.url,
          version: normalizedVersion,
          indexed_at: new Date().toISOString(),
        });
        seenNodeIds.add(prNodeId);
        prNodesAdded++;

        db.upsertNode({
          id: versionNodeId,
          type: 'breaking_change',
          name: `${repoName} ${normalizedVersion}`,
          source: 'sdk',
          indexed_at: new Date().toISOString(),
        });
        seenNodeIds.add(versionNodeId);
        writeChunk(versionNodeId, `${repoName} ${normalizedVersion} breaking changes release notes`);

        db.upsertEdge({
          from_id: prNodeId,
          to_id: versionNodeId,
          relationship: 'INCLUDED_IN',
          confidence: 1.0,
          source: 'sdk',
          metadata: {
            pr_number: pr.prNumber,
            version: normalizedVersion,
            url: pr.url,
            notes: pr.line,
          },
          detected_at: new Date().toISOString(),
        });
        edgesAdded++;

        writeChunk(prNodeId, `${repoName} PR #${pr.prNumber} ${normalizedVersion}\n${pr.line}`);

        for (const issueNumber of pr.fixesIssues) {
          const issueNodeId = `issue:${repoName}:#${issueNumber}`;

          db.upsertNode({
            id: issueNodeId,
            type: 'knowledge_article',
            name: `${repoName} issue #${issueNumber}`,
            source: 'sdk',
            indexed_at: new Date().toISOString(),
          });
          seenNodeIds.add(issueNodeId);

          db.upsertEdge({
            from_id: prNodeId,
            to_id: issueNodeId,
            relationship: 'FIXES',
            confidence: 1.0,
            source: 'sdk',
            metadata: {
              pr_number: pr.prNumber,
              issue_number: issueNumber,
              notes: pr.line,
            },
            detected_at: new Date().toISOString(),
          });
          edgesAdded++;

          writeChunk(issueNodeId, `${repoName} issue #${issueNumber}\n${pr.line}`);
        }
      }

      for (const change of breakingChanges) {
        const { version, line, type, target, replacement } = change;

        const normalizedVersion = normalizeVersion(version);

        const versionNodeId = `sdk:${repoName}:${normalizedVersion}`;
        const methodNodeId = `sdk_method:${repoName}:${target}`;

        db.upsertNode({
          id: versionNodeId,
          type: 'breaking_change',
          name: `${repoName} ${normalizedVersion}`,
          source: 'sdk',
          indexed_at: new Date().toISOString(),
        });
        seenNodeIds.add(versionNodeId);
        writeChunk(versionNodeId, `${repoName} ${normalizedVersion} breaking change ${type} ${target}${replacement ? ' replaced by ' + replacement : ''}\n${line}`);

        db.upsertNode({
          id: methodNodeId,
          type: 'sdk_method',
          name: `${target} (${repoName})`,
          source: 'sdk',
          indexed_at: new Date().toISOString(),
        });
        seenNodeIds.add(methodNodeId);
        writeChunk(methodNodeId, `${target} ${repoName} sdk method`);

        if (type === 'breaks') {
          const edge: Edge = {
            from_id: versionNodeId,
            to_id: methodNodeId,
            relationship: 'BREAKS',
            confidence: CHANGELOG_BREAKING_CONFIDENCE,
            source: 'sdk',
            metadata: {
              version: normalizedVersion,
              notes: line,
              statement: `${repoName} ${normalizedVersion} removes/breaks ${target}.`,
            },
            detected_at: new Date().toISOString(),
          };

          db.upsertEdge(edge);
          edgesAdded++;
        } else if (type === 'replaced_by' && replacement) {
          const replacementNodeId = `sdk_method:${repoName}:${replacement}`;

          db.upsertNode({
            id: replacementNodeId,
            type: 'sdk_method',
            name: `${replacement} (${repoName})`,
            source: 'sdk',
            indexed_at: new Date().toISOString(),
          });
          seenNodeIds.add(replacementNodeId);
          writeChunk(replacementNodeId, `${replacement} ${repoName} sdk method`);

          const edge: Edge = {
            from_id: methodNodeId,
            to_id: replacementNodeId,
            relationship: 'REPLACED_BY',
            confidence: CHANGELOG_BREAKING_CONFIDENCE,
            source: 'sdk',
            metadata: {
              version: normalizedVersion,
              notes: line,
              statement: `${target} in ${repoName} is replaced by ${replacement} as of ${normalizedVersion}.`,
            },
            detected_at: new Date().toISOString(),
          };

          db.upsertEdge(edge);
          edgesAdded++;
        }
      }

      const orphaned = [...existingNodeIds].filter(id => !seenNodeIds.has(id));
      if (orphaned.length > 0) db.deleteNodesCascadeBatch(orphaned);
    });

    if (breakingChanges.length > 0 || prReferences.length > 0) {
      log.info(
        `Parsed ${breakingChanges.length} breaking changes, ${prReferences.length} PR refs from ${changelogPath}`
      );
    }
  } catch (err) {
    log.error(
      'Failed to process changelog',
      `${changelogPath} — ${errorMessage(err)}`
    );
    return {
      edgesAdded: 0,
      prNodesAdded: 0,
      success: false,
    };
  }

  return { edgesAdded, prNodesAdded, success: true };
}

/**
 * Walk through samplesDir, find CHANGELOG files in each repo, parse them,
 * and create BREAKS and REPLACED_BY edges
 */
export async function parseChangelogs(
  db: DB,
  samplesDir: string,
  repoNameFilter?: string | string[],
): Promise<ChangelogParserResult> {
  let totalEdgesAdded = 0;
  let totalPRNodesAdded = 0;
  let reposProcessed = 0;
  const repoNames = repoNameFilter === undefined
    ? null
    : new Set(Array.isArray(repoNameFilter) ? repoNameFilter : [repoNameFilter]);

  try {
    const entries = readdirSync(samplesDir, { withFileTypes: true });
    const repoDirs = entries
      .filter((entry) => entry.isDirectory() && (!repoNames || repoNames.has(entry.name)))
      .map((entry) => ({ path: join(samplesDir, entry.name), name: entry.name }));

    for (const { path: repoDir, name: repoName } of repoDirs) {
      const existingNodeIds = listExistingChangelogNodeIds(db, repoName);

      // Find CHANGELOG file in this repo
      const changelogPath = findChangelogFile(repoDir);

      if (changelogPath) {
        const { edgesAdded, prNodesAdded, success } = processChangelogFile(
          changelogPath,
          repoName,
          db,
          existingNodeIds,
        );
        if (!success) continue;
        totalEdgesAdded += edgesAdded;
        totalPRNodesAdded += prNodesAdded;
        reposProcessed++;
      } else if (existingNodeIds.size > 0) {
        db.transaction(() => {
          deleteChangelogEdges(db, repoName);
          db.deleteNodesCascadeBatch([...existingNodeIds]);
        });
      }
    }

    log.info(
      `Processed ${reposProcessed} repos, added ${totalEdgesAdded} edges, ${totalPRNodesAdded} PR/issue nodes`
    );
  } catch (err) {
    log.error(
      'Failed to parse changelogs',
      errorMessage(err)
    );
  }

  return {
    edgesAdded: totalEdgesAdded,
    reposProcessed,
    prNodesAdded: totalPRNodesAdded,
  };
}
