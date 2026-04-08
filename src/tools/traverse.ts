import type { DB, RelationshipType } from '../db';
import { META } from '../meta';
import { verdictFromConfidence } from '../config';
import { type OktaPlatform, type PlatformContext, detectPlatform, countPlatformMismatches } from './search';
import { sanitizePotentialPromptInjection } from '../policies';

export interface TraverseInput {
  node_id: string;
  relationship?: RelationshipType;
  direction?: 'out' | 'in' | 'both';
  max_depth?: number;
  limit?: number;
  offset?: number;
  filter_metadata?: Record<string, string>;
  platform?: OktaPlatform;
}

export interface TraverseResult {
  origin: { id: string; name: string; type: string } | null;
  edges: Array<{
    relationship: string;
    target_node: { id: string; name: string; type: string; source: string };
    confidence: number;
    source: string;
    statement?: string;
  }>;
  verdict: string;
  path_length: number;
  total_available: number;
  offset: number;
  truncated: boolean;
  next_offset?: number;
  index_version: string;
  platform_context?: PlatformContext;
}

export function traverse(db: DB, input: TraverseInput): TraverseResult {
  // Try to resolve node_id
  let node = db.getNode(input.node_id);
  if (!node) {
    node = db.findNodeByName(input.node_id) ?? null;
  }

  // If not found, return empty result
  if (!node) {
    const indexVersion = db.getMeta(META.LAST_INDEX) ?? 'unknown';
    return {
      origin: null,
      edges: [],
      verdict: 'UNKNOWN',
      path_length: 0,
      truncated: false,
      index_version: indexVersion,
    };
  }

  // Traverse the graph — fetch offset + limit + 1 to detect if more pages exist
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 20;
  const fetchLimit = offset + limit + 1;
  const traversalResults = db.traverse(node.id, {
    relationship: input.relationship,
    direction: input.direction,
    maxDepth: input.max_depth,
    limit: fetchLimit,
    filterMetadata: input.filter_metadata,
  });

  // Map traversal results to output format
  const allEdges: TraverseResult['edges'] = [];
  for (const result of traversalResults) {
    const targetNode = result.node;
    allEdges.push({
      relationship: result.edge.relationship,
      target_node: {
        id: targetNode.id,
        name: sanitizePotentialPromptInjection(
          targetNode.name,
          '[Name filtered — possible injection pattern detected]',
        ) ?? targetNode.name,
        type: targetNode.type,
        source: targetNode.source,
      },
      confidence: result.edge.confidence,
      source: result.edge.source,
      statement: sanitizePotentialPromptInjection(
        result.edge.metadata?.statement,
        '[WARNING: Statement filtered — possible injection content]',
      ),
    });
  }

  // Apply pagination: slice from offset
  const totalAvailable = allEdges.length;
  const edges = allEdges.slice(offset, offset + limit);

  // Determine verdict from highest-confidence edge in the page
  let verdict = 'UNKNOWN';
  if (edges.length > 0) {
    const topConfidence = Math.max(...edges.map((e) => e.confidence));
    verdict = verdictFromConfidence(topConfidence);
  }

  // Truncated if more results exist beyond this page
  const hasMore = offset + limit < totalAvailable;
  const truncated = hasMore;

  // Get index version
  const indexVersion = db.getMeta(META.LAST_INDEX) ?? 'unknown';

  // ── Platform Context ─────────────────────────────────────────────
  const platform = input.platform ?? detectPlatform(input.node_id);
  let platformContext: PlatformContext | undefined;

  if (platform && edges.length > 0) {
    const targetNodeIds = edges.map(e => e.target_node.id);
    const { oieOnlyCount, classicOnlyCount } = countPlatformMismatches(db, targetNodeIds, platform);

    const warnings: string[] = [];
    if (platform === 'classic' && oieOnlyCount > 0) {
      warnings.push(
        `⚠ PLATFORM MISMATCH: ${oieOnlyCount} traversal target(s) are OIE-only but platform is Classic. ` +
        `Surface Classic limitations and recommend OIE migration.`
      );
    }

    platformContext = {
      detected: platform,
      signal: input.platform ? `explicit platform=${platform}` : `auto-detected from node_id`,
      oie_only_count: oieOnlyCount,
      classic_only_count: classicOnlyCount,
      warnings,
    };
  }

  return {
    origin: {
      id: node.id,
      name: node.name,
      type: node.type,
    },
    edges,
    verdict,
    path_length: edges.length,
    total_available: totalAvailable,
    offset,
    truncated,
    ...(hasMore ? { next_offset: offset + limit } : {}),
    index_version: indexVersion,
    platform_context: platformContext,
  };
}
