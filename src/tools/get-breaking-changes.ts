import type { DB } from '../db';
import { META } from '../meta';

export interface GetBreakingChangesInput {
  sdk: string;
  from_version?: string;
  to_version?: string;
}

export interface GetBreakingChangesResult {
  sdk: string;
  changes: Array<{
    relationship: 'BREAKS' | 'REPLACED_BY';
    affected: string;
    replacement?: string;
    version: string;
    confidence: number;
    source: string;
    statement?: string;
    migration_docs: Array<{ type: string; url: string; title?: string }>;
  }>;
  verdict: string;
  version_range_searched: string;
  index_version: string;
}

/**
 * Parse version string into numeric for comparison
 * e.g. "v1.2.3" -> 10203, "v10.0" -> 100000
 */
function parseVersionNum(v: string): number {
  const cleaned = v.replace(/^v/, '');
  const parts = cleaned.split('.').map(n => parseInt(n, 10) || 0);
  return (parts[0] || 0) * 10000 + (parts[1] || 0) * 100 + (parts[2] || 0);
}

/** Escape SQL LIKE wildcards (% and _) in user input */
function escapeLikeWildcards(s: string): string {
  return s.replace(/[%_]/g, '\\$&');
}

export async function getBreakingChanges(
  db: DB,
  input: GetBreakingChangesInput
): Promise<GetBreakingChangesResult> {
  const indexVersion = db.getMeta(META.LAST_INDEX) ?? 'unknown';

  // Sanitize SDK identifier: strip LIKE wildcards to prevent pattern injection
  const safeSdk = escapeLikeWildcards(input.sdk);

  // Find all nodes with this SDK
  const sdkNodes = db.queryAll<{ id: string; name: string; version: string }>(
    `SELECT id, name, version FROM nodes
     WHERE (id LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\') AND type = 'sdk_method'
     ORDER BY version DESC`,
    [`sdk:${safeSdk}:%`, `%${safeSdk}%`]
  );

  if (sdkNodes.length === 0) {
    return {
      sdk: input.sdk,
      changes: [],
      verdict: 'UNKNOWN',
      version_range_searched: `${input.from_version || 'any'} to ${input.to_version || 'any'}`,
      index_version: indexVersion,
    };
  }

  // Collect all breaking changes
  const changesMap = new Map<string, GetBreakingChangesResult['changes'][0]>();
  const fromVersionNum = input.from_version ? parseVersionNum(input.from_version) : -Infinity;
  const toVersionNum = input.to_version ? parseVersionNum(input.to_version) : Infinity;

  // Filter by version range
  const filteredSdkNodes = sdkNodes.filter(sdkNode => {
    if (!sdkNode.version) return true;
    const nodeVersionNum = parseVersionNum(sdkNode.version);
    return nodeVersionNum >= fromVersionNum && nodeVersionNum <= toVersionNum;
  });

  // Batch-fetch all BREAKS and REPLACED_BY edges for filtered SDK nodes
  const sdkNodeIds = filteredSdkNodes.map(n => n.id);
  const breaksBatch = db.getEdgesFromBatch(sdkNodeIds, 'BREAKS');
  const replacedByBatch = db.getEdgesFromBatch(sdkNodeIds, 'REPLACED_BY');

  const allBreakingEdges: Array<{ sdkNode: typeof filteredSdkNodes[0]; edge: ReturnType<typeof db.getEdgesFrom>[0] }> = [];
  const targetNodeIds = new Set<string>();

  for (const sdkNode of filteredSdkNodes) {
    for (const edge of [...(breaksBatch.get(sdkNode.id) ?? []), ...(replacedByBatch.get(sdkNode.id) ?? [])]) {
      allBreakingEdges.push({ sdkNode, edge });
      targetNodeIds.add(edge.to_id);
    }
  }

  const targetNodesMap = db.getNodesBatch([...targetNodeIds]);
  const targetIds = [...targetNodeIds];
  const explainedByBatch = db.getEdgesFromBatch(targetIds, 'EXPLAINED_BY');
  const documentedByBatch = db.getEdgesFromBatch(targetIds, 'DOCUMENTED_BY');

  const docNodeIds = new Set<string>();
  for (const targetId of targetIds) {
    for (const e of explainedByBatch.get(targetId) ?? []) docNodeIds.add(e.to_id);
    for (const e of documentedByBatch.get(targetId) ?? []) docNodeIds.add(e.to_id);
  }
  const docNodesMap = db.getNodesBatch([...docNodeIds]);

  for (const { sdkNode, edge } of allBreakingEdges) {
    const targetNode = targetNodesMap.get(edge.to_id);
    if (!targetNode) continue;

    const key = `${edge.relationship}:${targetNode.id}`;
    if (changesMap.has(key)) continue;

    const migrationDocs: GetBreakingChangesResult['changes'][0]['migration_docs'] = [];
    for (const docEdge of explainedByBatch.get(edge.to_id) ?? []) {
      const docNode = docNodesMap.get(docEdge.to_id);
      if (docNode) migrationDocs.push({ type: docNode.type, url: docNode.url || '', title: docNode.name });
    }
    for (const docEdge of documentedByBatch.get(edge.to_id) ?? []) {
      const docNode = docNodesMap.get(docEdge.to_id);
      if (docNode) migrationDocs.push({ type: docNode.type, url: docNode.url || '', title: docNode.name });
    }

    changesMap.set(key, {
      relationship: edge.relationship as 'BREAKS' | 'REPLACED_BY',
      affected: sdkNode.name,
      replacement: edge.relationship === 'REPLACED_BY' ? targetNode.name : undefined,
      version: sdkNode.version || 'unknown',
      confidence: edge.confidence,
      source: edge.source,
      statement: edge.metadata?.statement,
      migration_docs: migrationDocs,
    });
  }

  const changes = Array.from(changesMap.values());

  // Determine verdict
  let verdict: string;
  if (changes.length === 0) {
    verdict = 'UNKNOWN';
  } else {
    verdict = 'CONFIRMED';
  }

  return {
    sdk: input.sdk,
    changes,
    verdict,
    version_range_searched: `${input.from_version || 'any'} to ${input.to_version || 'any'}`,
    index_version: indexVersion,
  };
}
