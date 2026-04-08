import { readFileSync, lstatSync } from 'fs';
import { join } from 'path';
import type { DB } from '../db';
import { errorMessage } from '../config';

export interface WidgetApiExtractorResult {
  methodsExtracted: number;
  errors: string[];
}

export const WIDGET_API_REPO_NAME = 'okta-signin-widget';

const WIDGET_API_SOURCE_FILES = new Set(['README.md', 'docs/classic.md']);

interface ApiMethod {
  name: string;
  content: string;
  isOieOnly: boolean;
  isClassicOnly: boolean;
  isDeprecated: boolean;
}

export function shouldRunWidgetApiExtractor(
  repoName: string,
  changedFiles?: readonly string[],
): boolean {
  if (repoName !== WIDGET_API_REPO_NAME) return false;
  if (!changedFiles) return true;
  return changedFiles.some(file => WIDGET_API_SOURCE_FILES.has(file));
}

function listExistingWidgetMethodIds(db: DB, repoName: string): string[] {
  return db.queryAll<{ id: string }>(
    `SELECT id FROM nodes
     WHERE type = 'sdk_method' AND id LIKE ? AND name LIKE ?`,
    [`sdk:${repoName}:%`, `${repoName}/%`],
  ).map(row => row.id);
}

function resetWidgetMethodState(db: DB, nodeId: string): void {
  db.clearChunksForNode(nodeId);
  db.execute(
    `DELETE FROM edges
     WHERE from_id = ?
       AND source = 'readme-extracted'
       AND relationship IN ('ONLY_WORKS_IN', 'DEPRECATED')`,
    [nodeId],
  );
}

const OIE_MARKERS = [
  'only supported when using the okta identity engine',
  'oie only',
  'identity engine only',
];

const CLASSIC_MARKERS = [
  'classic engine only',
  'only in classic engine',
  'non-oidc',
];

/**
 * Strip Markdown link syntax so marker substring matching works.
 * "[Okta Identity Engine](#oie)" → "Okta Identity Engine"
 */
function stripMarkdownLinks(text: string): string {
  return text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

function isOieOnly(content: string): boolean {
  const lower = stripMarkdownLinks(content).toLowerCase();
  return OIE_MARKERS.some(m => lower.includes(m));
}

function isClassicOnly(content: string): boolean {
  const lower = stripMarkdownLinks(content).toLowerCase();
  return CLASSIC_MARKERS.some(m => lower.includes(m)) && !isOieOnly(content);
}

function isDeprecated(content: string): boolean {
  const lower = stripMarkdownLinks(content).toLowerCase();
  // Require compound signal: :warning: or "deprecated" alone is not enough.
  // Must have EITHER explicit "deprecated" keyword OR (:warning: paired with a recommendation).
  const hasDeprecatedKeyword = lower.includes('deprecated');
  const hasWarningWithRecommendation = lower.includes(':warning:') && (
    lower.includes('we recommend using') ||
    lower.includes('use showsignin') ||
    lower.includes('use showsignintogettokens') ||
    lower.includes('use showsigninandredirect')
  );
  return hasDeprecatedKeyword || hasWarningWithRecommendation;
}

/**
 * Parse the ## API Reference section of a Markdown file.
 * Returns one ApiMethod per ### heading found within that section.
 */
export function parseApiReferenceMethods(markdown: string): ApiMethod[] {
  const methods: ApiMethod[] = [];
  const lines = markdown.split('\n');

  let inApiReference = false;
  let currentMethod: string | null = null;
  let currentLines: string[] = [];

  for (const line of lines) {
    if (line.match(/^## API Reference/i)) {
      inApiReference = true;
      continue;
    }

    if (inApiReference && line.match(/^## /) && !line.match(/^## API Reference/i)) {
      if (currentMethod) {
        const content = currentLines.join('\n');
        methods.push({
          name: currentMethod,
          content,
          isOieOnly: isOieOnly(content),
          isClassicOnly: isClassicOnly(content),
          isDeprecated: isDeprecated(content),
        });
      }
      inApiReference = false;
      currentMethod = null;
      currentLines = [];
      continue;
    }

    if (!inApiReference) continue;

    const methodMatch = line.match(/^### (\w[\w]*)/);
    if (methodMatch) {
      if (currentMethod) {
        const content = currentLines.join('\n');
        methods.push({
          name: currentMethod,
          content,
          isOieOnly: isOieOnly(content),
          isClassicOnly: isClassicOnly(content),
          isDeprecated: isDeprecated(content),
        });
      }
      currentMethod = methodMatch[1];
      currentLines = [line];
      continue;
    }

    if (currentMethod) {
      currentLines.push(line);
    }
  }

  if (currentMethod && currentLines.length > 0) {
    const content = currentLines.join('\n');
    methods.push({
      name: currentMethod,
      content,
      isOieOnly: isOieOnly(content),
      isClassicOnly: isClassicOnly(content),
      isDeprecated: isDeprecated(content),
    });
  }

  return methods;
}

/**
 * Extract widget API methods from README and docs/classic.md.
 * Creates one sdk_method node per API method with FTS chunks.
 * Exported for testing with inline content.
 */
export function extractWidgetApiMethods(
  db: DB,
  readmeContent: string,
  classicContent: string,
  repoName: string
): { methodsExtracted: number; errors: string[] } {
  const errors: string[] = [];
  let methodsExtracted = 0;
  const now = new Date().toISOString();

  // Do NOT upsert platform:oie / platform:classic here — seedAuthTypes() already
  // seeds them with canonical names and source. Overwriting clobbers that data.

  // Merge methods from README and classic.md by name — OR-ing engine/deprecation flags
  // so a method marked "Classic Engine only" in classic.md is not dropped when it also
  // appears (without that marker) in README.
  const methodsByName = new Map<string, ApiMethod>();
  for (const method of [
    ...parseApiReferenceMethods(readmeContent),
    ...parseApiReferenceMethods(classicContent),
  ]) {
    const existing = methodsByName.get(method.name);
    if (!existing) {
      methodsByName.set(method.name, method);
    } else {
      methodsByName.set(method.name, {
        name: method.name,
        content: existing.content.length >= method.content.length ? existing.content : method.content,
        isOieOnly: existing.isOieOnly || method.isOieOnly,
        isClassicOnly: existing.isClassicOnly || method.isClassicOnly,
        isDeprecated: existing.isDeprecated || method.isDeprecated,
      });
    }
  }
  const methods = [...methodsByName.values()];

  // Snapshot only extractor-owned widget method nodes. Version/breaking-change
  // nodes share the sdk:${repo}: namespace and must not be touched here.
  const existingNodeIds = new Set(listExistingWidgetMethodIds(db, repoName));

  db.transaction(() => {
    for (const method of methods) {
      const nodeId = `sdk:${repoName}:${method.name}`;

      db.upsertNode({
        id: nodeId,
        type: 'sdk_method',
        name: `${repoName}/${method.name}`,
        source: 'sdk',
        indexed_at: now,
        metadata: {
          engine: method.isOieOnly ? 'oie' : method.isClassicOnly ? 'classic' : 'both',
          deprecated: method.isDeprecated,
          section: 'API Reference',
        },
      });

      // Replace only extractor-owned state for this method before rebuilding it.
      resetWidgetMethodState(db, nodeId);

      const chunk = `${repoName} | ${method.name}\n${method.content.substring(0, 500)}`;
      db.insertChunk(nodeId, chunk);

      if (method.isOieOnly) {
        db.upsertEdge({
          from_id: nodeId,
          to_id: 'platform:oie',
          relationship: 'ONLY_WORKS_IN',
          confidence: 0.85,
          source: 'readme-extracted',
          metadata: { statement: `${method.name} is OIE only` },
          detected_at: now,
        });
      }

      if (method.isClassicOnly) {
        db.upsertEdge({
          from_id: nodeId,
          to_id: 'platform:classic',
          relationship: 'ONLY_WORKS_IN',
          confidence: 0.85,
          source: 'readme-extracted',
          metadata: { statement: `${method.name} is Classic Engine only` },
          detected_at: now,
        });
      }

      // DEPRECATED edge only when explicit deprecation language is present in the method section.
      // NOT inferred from platform — requires explicit language in the method's own docs.
      if (method.isDeprecated) {
        const toId = method.isClassicOnly ? 'platform:classic' : 'platform:oie';
        db.upsertEdge({
          from_id: nodeId,
          to_id: toId,
          relationship: 'DEPRECATED',
          confidence: 0.8,
          source: 'readme-extracted',
          metadata: { statement: `${method.name} has explicit deprecation language in its docs` },
          detected_at: now,
        });
      }

      methodsExtracted++;
    }
  });

  // Cascade-delete sdk method nodes that were removed from the source docs
  const seenIds = new Set(methods.map(m => `sdk:${repoName}:${m.name}`));
  const orphaned = [...existingNodeIds].filter(id => !seenIds.has(id));
  if (orphaned.length > 0) db.deleteNodesCascadeBatch(orphaned);

  return { methodsExtracted, errors };
}

/**
 * Entry point called from indexer.ts.
 */
export async function runWidgetApiExtractor(
  db: DB,
  repoDir: string,
  repoName: string
): Promise<WidgetApiExtractorResult> {
  try {
    const readmePath = join(repoDir, 'README.md');
    const classicPath = join(repoDir, 'docs', 'classic.md');

    let readmeContent = '';
    let classicContent = '';

    // lstatSync guards: skip symlinks — they can point outside the repo directory
    const isSymlink = (p: string) => { try { return lstatSync(p).isSymbolicLink(); } catch { return true; } };
    try { if (!isSymlink(readmePath)) readmeContent = readFileSync(readmePath, 'utf-8'); } catch { /* missing is ok */ }
    try { if (!isSymlink(classicPath)) classicContent = readFileSync(classicPath, 'utf-8'); } catch { /* missing is ok */ }

    return extractWidgetApiMethods(db, readmeContent, classicContent, repoName);
  } catch (err) {
    return {
      methodsExtracted: 0,
      errors: [`widget-api-methods extractor failed: ${errorMessage(err)}`],
    };
  }
}
