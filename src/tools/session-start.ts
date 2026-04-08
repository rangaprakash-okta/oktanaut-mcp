import type { DB } from '../db';
import { INDEX_FRESHNESS_THRESHOLD_MS, loadConfig } from '../config';
import { META } from '../meta';
import { deriveOpenApiFamilies } from '../openapi-families';

export interface SessionStartResult {
  db_stats: { nodes: number; edges: number; last_sync: string | null; last_crawl: string | null };
  stale: boolean;
  stale_edges_count: number;
  top_gaps: Array<{ query: string; count: number }>;
  coverage: {
    sdks: string[];
    specs: string[];
    missing: string[];
    sdk_family_count?: number;
    canonical_sdk_method_count?: number;
    endpoint_count?: number;
    endpoint_chunk_pct?: number;
    indexed_spec_family_count?: number;
    repo_spec_count?: number;
    parity_gap_count?: number;
    manifest_gap_count?: number;
  };
  components: string[];
  message: string;
  verdict: 'CONFIRMED' | 'PROBABLE';
  index_version: string;
  enforcer_mode: string;
}

export function sessionStart(db: DB, enforcerMode?: string): SessionStartResult {
  // Get database statistics
  const stats = db.getStats();

  // Check if database is stale (last sync > 24 hours ago)
  let stale = false;
  if (stats.lastSync) {
    const lastSyncTime = new Date(stats.lastSync).getTime();
    const now = Date.now();
    stale = now - lastSyncTime > INDEX_FRESHNESS_THRESHOLD_MS;
  } else {
    // If no sync has ever happened, mark as stale
    stale = true;
  }

  // Get stale edges count
  const staleEdgesCount = db.getStaleEdgesCount();

  // Get top unknown queries (top 3)
  const topGaps = db.getTopUnknownQueries(3);

  // Preserve legacy version arrays for compatibility with older callers/tests.
  const versionRows = db.queryAll<{ type: string; version: string }>(
    `SELECT DISTINCT type, version FROM nodes WHERE type IN ('sdk_method', 'endpoint') AND version IS NOT NULL`
  );
  const sdks: string[] = [];
  const specs: string[] = [];
  for (const row of versionRows) {
    if (row.type === 'sdk_method') sdks.push(row.version);
    else specs.push(row.version);
  }

  const coverageSummary = db.getCoverageSummary();
  let configuredOpenApiFamilyCount: number | undefined;
  try {
    configuredOpenApiFamilyCount = deriveOpenApiFamilies(loadConfig().openApiSpecs).length;
  } catch {
    configuredOpenApiFamilyCount = undefined;
  }
  const missing: string[] = [];
  if (coverageSummary.parityGapCount > 0) {
    missing.push(`${coverageSummary.parityGapCount.toLocaleString()} parity gaps`);
  }
  if (coverageSummary.manifestGapCount > 0) {
    missing.push(`${coverageSummary.manifestGapCount} manifest gaps`);
  }

  // Get component names
  const components = db.getComponentNames();

  // Generate human-readable message
  let message = `Oktanaut index ready. ${stats.nodes} nodes, ${stats.edges} edges. ${stale ? 'WARNING: index is stale (last sync > 24h ago)' : 'Index is fresh'}.`;
  const effectiveMode = enforcerMode ?? 'block';
  if (effectiveMode !== 'block') {
    message += ` SECURITY WARNING: Enforcer is ${effectiveMode}.`;
  }

  // Get index version from meta
  const indexVersion = db.getMeta(META.LAST_INDEX) ?? 'unknown';

  return {
    db_stats: {
      nodes: stats.nodes,
      edges: stats.edges,
      last_sync: stats.lastSync,
      last_crawl: stats.lastCrawl,
    },
    stale,
    stale_edges_count: staleEdgesCount,
    top_gaps: topGaps,
    coverage: {
      sdks: sdks.filter((s) => s !== null && s !== undefined) as string[],
      specs: specs.filter((s) => s !== null && s !== undefined) as string[],
      missing,
      sdk_family_count: coverageSummary.sdkFamilies.length,
      canonical_sdk_method_count: coverageSummary.canonicalSdkMethodCount,
      endpoint_count: coverageSummary.endpointCoverage.total,
      endpoint_chunk_pct: coverageSummary.endpointCoverage.pct,
      indexed_spec_family_count:
        coverageSummary.indexedSpecFamilyCount > 0
          ? coverageSummary.indexedSpecFamilyCount
          : (coverageSummary.endpointCoverage.total > 0 ? configuredOpenApiFamilyCount : undefined),
      repo_spec_count: coverageSummary.repoSpecCount,
      parity_gap_count: coverageSummary.parityGapCount,
      manifest_gap_count: coverageSummary.manifestGapCount,
    },
    components,
    message,
    verdict: stale ? 'PROBABLE' : 'CONFIRMED',
    index_version: indexVersion,
    enforcer_mode: effectiveMode,
  };
}
