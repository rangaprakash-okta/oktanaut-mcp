import { readFileSync, lstatSync } from 'fs';
import { join } from 'path';
import Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'crypto';
import { modelFor, estimateCost, logUsage } from '../llm';
import type { NodeType } from '../db';
import { type DB, VALID_RELATIONSHIP_TYPES } from '../db';
import type { OktanautConfig } from '../config';
import { errorMessage } from '../config';
import { log } from '../log';
import { cancelCheck, waitForAbortableDelay } from '../cancellation';

// ============================================================================
// Types
// ============================================================================

export interface ReadmeExtractorResult {
  edgesExtracted: number;
  errors: string[];
}

export interface ReadmeExtractorOptions {
  signal?: AbortSignal;
  retryDelayMs?: number;
  retryJitterMs?: number;
}

interface ExtractedEdge {
  from_component: string;
  to_component: string;
  relationship: 'INCOMPATIBLE_WITH' | 'REQUIRES' | 'ONLY_WORKS_IN' | 'RECOMMENDED_FOR' | 'PREFERRED_OVER' | 'REPLACED_BY' | 'DEPRECATED';
  confidence: number;
  evidence: string;
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Read a file, return null if not found
 */
async function readFile(repoDir: string, filename: string): Promise<string | null> {
  try {
    const filePath = join(repoDir, filename);
    // Reject symlinks — a file like README.md -> ../../secret would exfiltrate local data via LLM
    try {
      if (lstatSync(filePath).isSymbolicLink()) return null;
    } catch {
      return null; // File doesn't exist or is inaccessible
    }
    return readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
}

/**
 * Parse CHANGELOG.md and return top 20 entries as a string
 */
export async function extractChangelogTop20(repoDir: string): Promise<string> {
  const content = await readFile(repoDir, 'CHANGELOG.md');
  if (!content) return '';

  // Split by version headers and take top 20 sections
  const lines = content.split('\n');
  const result: string[] = [];
  let lineCount = 0;

  for (const line of lines) {
    result.push(line);
    lineCount++;
    // Limit to approximately 4000 characters worth of content
    if (lineCount > 400) break;
  }

  return result.join('\n');
}

/**
 * Convert component name to node ID
 */
export function toNodeId(componentName: string): string {
  const name = componentName.toLowerCase().trim();

  // Platform/engine types
  if (['oie', 'identity engine', 'okta identity engine'].includes(name)) {
    return 'platform:oie';
  }
  if (['classic', 'classic engine'].includes(name)) {
    return 'platform:classic';
  }

  // Auth types
  if (['custom authenticator', 'custom-authenticator', 'devices sdk'].includes(name)) {
    return 'auth:custom-authenticator';
  }

  // SDK names
  if (name.startsWith('okta-') || name.startsWith('terraform-')) {
    return `sdk:${name}`;
  }

  // Default: use as-is with sdk: prefix
  return `sdk:${name.replace(/\s+/g, '-')}`;
}

/**
 * Determine node type based on node ID prefix
 */
function nodeTypeFromId(id: string): NodeType {
  if (id.startsWith('platform:')) return 'auth_type';  // platform concepts
  if (id.startsWith('auth:')) return 'auth_type';       // auth patterns
  if (id.startsWith('sdk:')) return 'sdk_method';       // SDK nodes
  return 'sdk_method';                                   // default
}

// ============================================================================
// LLM Extraction
// ============================================================================

/**
 * Make ONE LLM call per source type to extract edges.
 * Retries once with backoff on rate-limit errors to avoid silent data loss.
 */
async function extractEdgesFromSource(
  sourceContent: string,
  sourceType: 'changelog' | 'readme' | 'migration',
  repoName: string,
  db: DB,
  config: OktanautConfig,
  retryCount = 0,
  options: ReadmeExtractorOptions = {},
): Promise<ExtractedEdge[] | null> {
  const { signal, retryDelayMs = 2000, retryJitterMs = 1000 } = options;
  if (cancelCheck(signal)) return [];

  if (!sourceContent || sourceContent.trim().length === 0) {
    return [];
  }

  // Hash check — skip if content unchanged since last extraction
  const contentHash = createHash('sha256').update(`${repoName}|${sourceContent}`).digest('hex');
  const storedHash = db.getHash(repoName, sourceType);
  if (storedHash === contentHash) {
    return null; // unchanged — skip LLM call
  }

  const client = new Anthropic({ baseURL: process.env.ANTHROPIC_BASE_URL });

  const model = modelFor(config, 'extract-edges');

  try {
    if (cancelCheck(signal)) return [];
    const response = await client.messages.create({
    model,
    temperature: 0,
    max_tokens: 2000,
    tools: [
      {
        name: 'extract_edges',
        description: 'Extract SDK relationship edges from documentation',
        input_schema: {
          type: 'object' as const,
          properties: {
            edges: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  from_component: {
                    type: 'string',
                    description: 'SDK/component name (e.g., "okta-auth-js")',
                  },
                  to_component: {
                    type: 'string',
                    description: 'Other SDK/component/concept name',
                  },
                  relationship: {
                    type: 'string',
                    enum: [
                      'INCOMPATIBLE_WITH',
                      'REQUIRES',
                      'ONLY_WORKS_IN',
                      'RECOMMENDED_FOR',
                      'PREFERRED_OVER',
                      'REPLACED_BY',
                      'DEPRECATED',
                    ],
                  },
                  confidence: { type: 'number', minimum: 0, maximum: 1 },
                  evidence: {
                    type: 'string',
                    description: 'Exact quote from source that supports this relationship',
                  },
                },
                required: ['from_component', 'to_component', 'relationship', 'confidence', 'evidence'],
              },
            },
          },
          required: ['edges'],
        },
      },
    ],
    tool_choice: { type: 'tool' as const, name: 'extract_edges' },
    messages: [
      {
        role: 'user',
        content: `Extract cross-SDK relationships from this ${sourceType} for the ${repoName} SDK.

CRITICAL RULES:
1. ONLY extract relationships EXPLICITLY stated in the text
2. Do NOT infer or assume relationships not directly written
3. Include ONLY edges with confidence >= 0.7
4. For each edge, include the EXACT QUOTE from the text as evidence

RELATIONSHIP DEFINITIONS:
- INCOMPATIBLE_WITH: Explicitly stated incompatibility ("X cannot be used with Y", "X is not supported with Y")
- REQUIRES: Explicit dependency ("X requires Y", "X needs Y to work")
- ONLY_WORKS_IN: Explicit platform/engine constraint ("X only works in Y", "X is OIE only", "requires Identity Engine", "Classic Engine only", "not supported in Classic")
- RECOMMENDED_FOR: Explicit recommendation ("use X for Y", "X is recommended when Y")
- PREFERRED_OVER: Explicit preference ("X is preferred over Y", "use X instead of Y")
- REPLACED_BY: Explicit succession ("X is replaced by Y", "Y replaces X", "X is deprecated, use Y")
- DEPRECATED: Explicit deprecation without a named successor ("X is deprecated", "X is legacy", "X is no longer actively developed")

${sourceType.toUpperCase()} content:
${sourceContent.substring(0, 4000)}`,
      },
    ],
    });

    const toolUse = response.content.find((b) => b.type === 'tool_use');
    if (!toolUse || toolUse.type !== 'tool_use') {
      return [];
    }

    const result = toolUse.input as { edges?: ExtractedEdge[] };
    if (!Array.isArray(result?.edges)) return [];
    const edges = result.edges.filter((e) => {
      // Runtime type check — TypeScript cast above does not protect at runtime.
      // Reject unknown relationship types to prevent LLM-injected fake edges from
      // reaching the graph and escalating confidence scores.
      if (!VALID_RELATIONSHIP_TYPES.has(e.relationship)) {
        log.warn(`Rejected LLM edge with unknown relationship type: "${e.relationship}" (${e.from_component}→${e.to_component})`);
        return false;
      }
      return e.confidence >= 0.7;
    });

    // Log usage
    logUsage(db, 'extract-edges', model, response.usage.input_tokens, response.usage.output_tokens,
      estimateCost(response.usage.input_tokens, response.usage.output_tokens, model));

    // Store hash on success
    db.putHash(repoName, sourceType, contentHash);

    return edges;
  } catch (err: unknown) {
    const isRateLimit = err instanceof Error &&
      (err.message.includes('rate_limit') || err.message.includes('429') || err.message.includes('overloaded'));

    if (isRateLimit && retryCount < 1) {
      const delay = retryDelayMs + Math.random() * retryJitterMs;
      log.warn(`Rate limited for ${repoName}/${sourceType}, retrying in ${Math.round(delay)}ms`);
      const delayCompleted = await waitForAbortableDelay(delay, signal);
      if (!delayCompleted || cancelCheck(signal)) return [];
      return extractEdgesFromSource(sourceContent, sourceType, repoName, db, config, retryCount + 1, options);
    }

    const errMsg   = errorMessage(err);
    const baseURL  = process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com';
    const apiKey   = process.env.ANTHROPIC_API_KEY;
    const authTok  = process.env.ANTHROPIC_AUTH_TOKEN;
    const maskKey  = (k: string) =>
      k.length > 10 ? `${k.slice(0, 8)}***${k.slice(-4)}` : '***hidden***';
    const authInfo = apiKey
      ? `x-api-key: ${maskKey(apiKey)}`
      : authTok
        ? `Bearer: ${maskKey(authTok)}`
        : 'none — no ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN set';

    log.error(`LLM call failed for ${repoName}/${sourceType}`, errMsg);
    log.info(
      `endpoint: ${baseURL}/v1/messages  ·  model: ${model}  ·  auth: ${authInfo}`,
    );
    return [];
  }
}

// ============================================================================
// Main Orchestration
// ============================================================================

/**
 * Main extraction function
 */
export async function runReadmeExtractor(
  db: DB,
  repoDir: string,
  repoName: string,
  config: OktanautConfig,
  options: ReadmeExtractorOptions = {},
): Promise<ReadmeExtractorResult> {
  const { signal } = options;
  const errors: string[] = [];
  let edgesExtracted = 0;

  if (cancelCheck(signal)) {
    return { edgesExtracted, errors };
  }

  try {
    // Step 1: Read all three source files
    const [changelog, readme, migration] = await Promise.all([
      extractChangelogTop20(repoDir),
      readFile(repoDir, 'README.md'),
      readFile(repoDir, 'MIGRATION.md'),
    ]);
    if (cancelCheck(signal)) {
      return { edgesExtracted, errors };
    }

    // Step 2: Make THREE separate LLM calls (one per source with content)
    const [changelogResult, readmeResult, migrationResult] = await Promise.all([
      changelog ? extractEdgesFromSource(changelog, 'changelog', repoName, db, config, 0, options) : Promise.resolve([]),
      readme ? extractEdgesFromSource(readme, 'readme', repoName, db, config, 0, options) : Promise.resolve([]),
      migration ? extractEdgesFromSource(migration, 'migration', repoName, db, config, 0, options) : Promise.resolve([]),
    ]);
    if (cancelCheck(signal)) {
      return { edgesExtracted, errors };
    }

    const allEdges = [
      ...(changelogResult ?? []),
      ...(readmeResult ?? []),
      ...(migrationResult ?? []),
    ];

    const sources = [changelogResult, readmeResult, migrationResult];
    const skippedCount = sources.filter(r => r === null).length;
    if (skippedCount > 0) {
      log.info(`${skippedCount} source(s) skipped (unchanged) for ${repoName}`);
    }

    // If ALL sources were cached (null = unchanged), skip the delete — nothing changed.
    // If ANY source ran but returned zero edges, we must still delete stale edges:
    // a relationship that disappeared from source text would survive indefinitely
    // otherwise, because the stored hash suppresses future retries.
    const allSourcesCached = sources.every(r => r === null);
    if (allSourcesCached) {
      return { edgesExtracted: 0, errors };
    }
    if (allEdges.length === 0) {
      // At least one source ran and returned nothing — remove stale edges now
      db.transaction(() => {
        db.deleteStaleEdges('readme-extracted', repoName);
      });
      return { edgesExtracted: 0, errors };
    }

    // Step 3 + 4: Delete stale edges and insert new edges atomically in a transaction
    const startTime = Date.now();
    if (cancelCheck(signal)) {
      return { edgesExtracted, errors };
    }
    db.transaction(() => {
      db.deleteStaleEdges('readme-extracted', repoName);

      // Step 4: Insert new edges
      const now = new Date().toISOString();
      for (const edge of allEdges) {
        const fromNodeId = toNodeId(edge.from_component);
        const toNodeId2 = toNodeId(edge.to_component);

        // Ensure nodes exist
        db.upsertNode({
          id: fromNodeId,
          type: nodeTypeFromId(fromNodeId),
          name: edge.from_component,
          source: 'readme-extracted',
          indexed_at: now,
        });

        db.upsertNode({
          id: toNodeId2,
          type: nodeTypeFromId(toNodeId2),
          name: edge.to_component,
          source: 'readme-extracted',
          indexed_at: now,
        });

        // Insert edge
        db.upsertEdge({
          from_id: fromNodeId,
          to_id: toNodeId2,
          relationship: edge.relationship,
          confidence: edge.confidence,
          source: 'readme-extracted',
          metadata: {
            statement: edge.evidence,
          },
          detected_at: now,
        });

        edgesExtracted++;
      }
    });

    const duration = Date.now() - startTime;
    log.info(`Extracted ${edgesExtracted} edges from ${repoName} in ${duration}ms`);
  } catch (err) {
    const message = errorMessage(err);
    errors.push(`README extraction failed for ${repoName}: ${message}`);
  }

  return { edgesExtracted, errors };
}
