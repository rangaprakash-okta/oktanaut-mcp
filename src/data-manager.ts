import { DB } from './db';
import type { OktanautConfig } from './config';
import { CHUNK_INTEGRITY_THRESHOLDS, errorMessage } from './config';
import { META } from './meta';
import { readdirSync } from 'fs';
import { log } from './log';
import { cancelCheck } from './cancellation';

interface IntegrityCheckParseResult {
  nodesAdded: number;
}

export interface IntegrityCheckOptions {
  signal?: AbortSignal;
  runIndexFn?: (options?: { signal?: AbortSignal }) => Promise<void>;
  parseReposFn?: (
    db: DB,
    samplesDir: string,
    repoNameFilter: string,
    options?: { signal?: AbortSignal },
  ) => Promise<IntegrityCheckParseResult>;
}

// ============================================================================
// Integrity Check
// ============================================================================

/**
 * Run structural integrity checks at server startup.
 * Usually fast when nothing is wrong.
 *
 * Checks:
 * - Zero-chunk repos (re-parse them)
 * - Ghost nodes (prefixes not in samplesDir)
 * - Summaries FTS mismatch (recoverFTSSync)
 * - Redundant crawl targets from okta-developer-docs
 * - Non-file chunk gaps (endpoints, issues, SDK method stubs)
 */
export async function runIntegrityCheck(
  db: DB,
  config: OktanautConfig,
  options: IntegrityCheckOptions = {},
): Promise<void> {
  if (!config.dataManager.autoRepairOnStartup) return;

  const {
    signal,
    runIndexFn,
    parseReposFn,
  } = options;

  if (signal?.aborted) return;

  const start = Date.now();
  db.setMeta(META.REPAIR_IN_PROGRESS, '1');

  try {
    let nodesAdded = 0;
    let edgesAdded = 0;

    if (cancelCheck(signal)) return;

    // --- Bootstrap: empty DB with repos present → run full index ---
    const nodeCount = db.queryAll<{ count: number }>('SELECT COUNT(*) as count FROM nodes')[0]?.count ?? 0;
    if (nodeCount === 0) {
      let repoCount = 0;
      try {
        repoCount = readdirSync(config.samplesDir, { withFileTypes: true })
          .filter(e => e.isDirectory() && !e.name.startsWith('.')).length;
      } catch { /* samplesDir missing — skip */ }

      if (repoCount > 0) {
        if (cancelCheck(signal)) return;
        log.info(`Empty index detected (${repoCount} repos available) — running full index...`);
        if (runIndexFn) {
          await runIndexFn({ signal });
        } else {
          const { runIndex } = await import('./indexer');
          await runIndex({ signal });  // creates its own DB connection; server's db sees data via WAL after this returns
        }
        if (cancelCheck(signal)) return;
        log.info('Bootstrap index complete.');
      }
    }

    if (cancelCheck(signal)) return;

    // --- Get valid repo names from samplesDir ---
    let validRepos: Set<string>;
    try {
      const entries = readdirSync(config.samplesDir, { withFileTypes: true });
      validRepos = new Set(
        entries.filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name)
      );
    } catch (err: unknown) {
      log.error('Failed to read samplesDir', errorMessage(err));
      validRepos = new Set();
    }

    if (cancelCheck(signal)) return;

    // --- Ghost node cleanup ---
    if (validRepos.size > 0) {
      const ghostsRemoved = db.removeGhostNodes(validRepos);
      if (ghostsRemoved > 0) {
        log.info(`Integrity: removed ${ghostsRemoved} ghost nodes`);
      }
    }

    if (cancelCheck(signal)) return;

    // --- Summaries FTS mismatch ---
    db.recoverFTSSync();

    if (cancelCheck(signal)) return;

    // --- Orphan sweep: chunks, summaries, stale_edges, retention policies ---
    const sweep = db.sweepOrphans();
    const sweepTotal = sweep.orphanedChunks + sweep.orphanedSummaryFTS + sweep.orphanedEdges +
      sweep.expiredStaleEdges + sweep.prunedUnknownQueries + sweep.prunedSyncLog + sweep.prunedLLMUsage;
    if (sweepTotal > 0) {
      log.info(`Integrity: swept ${sweepTotal} orphaned/expired records`);
    }

    if (cancelCheck(signal)) return;

    // --- Redundant crawl targets ---
    db.queryAll(`DELETE FROM crawl_targets WHERE source = 'okta-developer-docs'`);

    if (cancelCheck(signal)) return;

    // --- Non-file chunk gap repair (endpoints, issues, breaking changes) ---
    const chunkGapRepairs = repairChunkGaps(db, config);
    if (chunkGapRepairs > 0) {
      log.info(`Integrity: repaired ${chunkGapRepairs} missing non-file chunks (endpoints, changelogs)`);
    }

    if (cancelCheck(signal)) return;

    // --- Zero-chunk repos ---
    if (validRepos.size > 0) {
      const reposWithNodes = db.queryAll<{ prefix: string }>(
        `SELECT DISTINCT
           CASE
             WHEN id LIKE 'file:%' THEN SUBSTR(id, 6, CASE WHEN INSTR(SUBSTR(id, 6), '/') > 0 THEN INSTR(SUBSTR(id, 6), '/') - 1 ELSE LENGTH(SUBSTR(id, 6)) END)
             WHEN id LIKE 'sdk:%'  THEN SUBSTR(id, 5, CASE WHEN INSTR(SUBSTR(id, 5), ':') > 0 THEN INSTR(SUBSTR(id, 5), ':') - 1 ELSE LENGTH(SUBSTR(id, 5)) END)
             ELSE NULL
           END as prefix
         FROM nodes
         WHERE id LIKE 'file:%' OR id LIKE 'sdk:%'`
      );

      // Batch-fetch chunk counts per repo prefix in one query (replaces N COUNT queries)
      const prefixes = reposWithNodes.map(r => r.prefix).filter(Boolean) as string[];
      const chunkCountMap = new Map<string, number>();
      if (prefixes.length > 0) {
        const chunkRows = db.queryAll<{ prefix: string; count: number }>(
          `SELECT SUBSTR(node_id, 6, CASE WHEN INSTR(SUBSTR(node_id, 6), '/') > 0 THEN INSTR(SUBSTR(node_id, 6), '/') - 1 ELSE LENGTH(SUBSTR(node_id, 6)) END) as prefix,
           COUNT(*) as count
           FROM chunks_fts
           WHERE node_id LIKE 'file:%'
           GROUP BY prefix`
        );
        for (const row of chunkRows) chunkCountMap.set(row.prefix, row.count);
      }

      if (cancelCheck(signal)) return;

      for (const prefix of prefixes) {
        if (cancelCheck(signal)) return;
        if ((chunkCountMap.get(prefix) ?? 0) > 0) continue;
        try {
          const result = parseReposFn
            ? await parseReposFn(db, config.samplesDir, prefix, { signal })
            : await import('./parsers/repo').then(({ parseRepos }) => parseRepos(db, config.samplesDir, prefix, { signal }));
          if (cancelCheck(signal)) return;
          nodesAdded += result.nodesAdded;
          log.info(`Integrity: re-parsed zero-chunk repo "${prefix}" (${result.nodesAdded} nodes)`);
        } catch (err: unknown) {
          const message = errorMessage(err);
          log.error(`Integrity: failed to re-parse "${prefix}"`, message);
        }
      }
    }

    if (cancelCheck(signal)) return;

    const durationMs = Date.now() - start;
    db.setMeta(META.LAST_REPAIR, new Date().toISOString());
    db.writeHealthLog(
      { source: 'integrity_repair', status: 'ok', nodesAdded, edgesAdded, durationMs },
      config.dataManager.healthLogRetention
    );

  } catch (err: unknown) {
    const durationMs = Date.now() - start;
    const message = errorMessage(err);
    log.error('Integrity check failed', message);
    db.writeHealthLog(
      { source: 'integrity_repair', status: 'error', durationMs, error: message },
      config.dataManager.healthLogRetention
    );
  } finally {
    db.setMeta(META.REPAIR_IN_PROGRESS, '0');
  }
}

// ============================================================================
// Chunk Gap Repair — auto-fix nodes without FTS chunks
// ============================================================================

/**
 * Detect and repair non-file nodes that lost their FTS chunks.
 *
 * Endpoints, breaking_change versions, PR refs, and issue refs all get chunks
 * inserted during indexing — but clearChunks() wipes ALL chunks, and if a
 * subsequent parser crashes or the order changes, these chunks vanish silently.
 *
 * This function detects the gap and regenerates chunks from node metadata,
 * without needing to re-run the full parser pipeline.
 *
 * Called at server startup as part of runIntegrityCheck().
 */
export function repairChunkGaps(db: DB, config: OktanautConfig): number {
  let repaired = 0;

  // --- Endpoint chunks: node name is "METHOD /path", metadata has operationId/summary/tags ---
  const endpointsWithoutChunks = db.queryAll<{ id: string; name: string; metadata: string | null }>(
    `SELECT n.id, n.name, n.metadata FROM nodes n
     WHERE n.type = 'endpoint'
     AND n.id NOT IN (SELECT DISTINCT node_id FROM chunks_fts WHERE node_id LIKE 'endpoint:%')`
  );
  if (endpointsWithoutChunks.length > 0) {
    db.transaction(() => {
      for (const ep of endpointsWithoutChunks) {
        const parts: string[] = [ep.name];
        if (ep.metadata) {
          try {
            const meta = JSON.parse(ep.metadata);
            if (meta.summary) parts.push(meta.summary);
            if (meta.operationId) parts.push(meta.operationId);
          } catch { /* corrupt metadata — use name only */ }
        }
        db.insertChunk(ep.id, parts.filter(Boolean).join(' '));
        repaired++;
      }
    });
    log.info(`Chunk repair: restored ${endpointsWithoutChunks.length} endpoint chunks`);
  }

  // --- Issue node chunks: "issue:repoName:#N" ---
  const issuesWithoutChunks = db.queryAll<{ id: string; name: string }>(
    `SELECT n.id, n.name FROM nodes n
     WHERE n.id LIKE 'issue:%'
     AND n.id NOT IN (SELECT DISTINCT node_id FROM chunks_fts WHERE node_id LIKE 'issue:%')`
  );
  if (issuesWithoutChunks.length > 0) {
    // Batch-fetch all FIXES edge notes in one query (avoids N+1)
    const fixesNotes = db.queryAll<{ to_id: string; notes: string }>(
      `SELECT to_id, json_extract(metadata, '$.notes') as notes FROM edges
       WHERE relationship = 'FIXES' AND to_id LIKE 'issue:%'`
    );
    const notesMap = new Map(fixesNotes.map(r => [r.to_id, r.notes ?? '']));

    db.transaction(() => {
      for (const issue of issuesWithoutChunks) {
        const notes = notesMap.get(issue.id) ?? '';
        db.insertChunk(issue.id, `${issue.name}\n${notes}`.trim());
        repaired++;
      }
    });
    log.info(`Chunk repair: restored ${issuesWithoutChunks.length} issue chunks`);
  }

  // --- SDK method stub chunks: nodes from edge-detector without any file content ---
  const sdkStubsWithoutChunks = db.queryAll<{ id: string; name: string }>(
    `SELECT n.id, n.name FROM nodes n
     WHERE n.type = 'sdk_method' AND n.id LIKE 'sdk_method:%'
     AND n.id NOT IN (SELECT DISTINCT node_id FROM chunks_fts)
     LIMIT 5000`
  );
  if (sdkStubsWithoutChunks.length > 0) {
    db.transaction(() => {
      for (const stub of sdkStubsWithoutChunks) {
        // Reconstruct from name: "methodName (apiPath)" or "methodName (repoName)"
        db.insertChunk(stub.id, `${stub.name} sdk method`);
        repaired++;
      }
    });
    log.info(`Chunk repair: restored ${sdkStubsWithoutChunks.length} sdk_method stub chunks`);
  }

  return repaired;
}

// ============================================================================
// Post-Index Verification — guardrail after full index
// ============================================================================

/**
 * Verify chunk integrity after a full index run.
 * Returns a list of gap descriptions. Empty list = all clear.
 *
 * Called at the end of runIndex() to catch silent data loss before
 * announcing success.
 */
export function verifyChunkIntegrity(db: DB): string[] {
  const gaps: string[] = [];

  // Check only types with thresholds.
  // endpoint: prefix scan (fast — 'endpoint:%' hits the node_id prefix index).
  // help_doc: JOIN query — the crawler writes web:\${url} node IDs, not file:*
  //   paths, so a file:%developer-docs% prefix silently misses all crawler nodes.
  //   INNER JOIN starts from nodes WHERE type='help_doc' (small) and looks up
  //   chunks_fts by node_id (indexed), so no full-table scan.
  const prefixForType: Record<string, string | null> = {
    endpoint: 'endpoint:%',
    help_doc: null, // handled by JOIN below
  };

  for (const [type, threshold] of Object.entries(CHUNK_INTEGRITY_THRESHOLDS)) {
    const totalRow = db.queryAll<{ count: number }>(
      'SELECT COUNT(*) as count FROM nodes WHERE type = ?', [type]
    );
    const total = totalRow[0]?.count ?? 0;
    if (total === 0) continue;

    let withChunks = 0;
    const prefix = prefixForType[type];
    if (prefix !== null && prefix !== undefined) {
      const row = db.queryAll<{ count: number }>(
        'SELECT COUNT(DISTINCT node_id) as count FROM chunks_fts WHERE node_id LIKE ?', [prefix]
      );
      withChunks = row[0]?.count ?? 0;
    } else {
      // JOIN-based count — accurate for mixed-prefix node types (e.g. help_doc)
      const row = db.queryAll<{ count: number }>(
        `SELECT COUNT(DISTINCT c.node_id) as count
         FROM chunks_fts c
         JOIN nodes n ON c.node_id = n.id
         WHERE n.type = ?`, [type]
      );
      withChunks = row[0]?.count ?? 0;
    }

    const pct = withChunks / total;
    if (pct < threshold) {
      gaps.push(`${type}: ${withChunks}/${total} have chunks (${(pct * 100).toFixed(0)}%) — expected >${(threshold * 100).toFixed(0)}%`);
    }
  }

  // Check: edge relationship coverage
  const edgeCounts = db.queryAll<{ relationship: string; count: number }>(
    `SELECT relationship, COUNT(*) as count FROM edges GROUP BY relationship`
  );
  const edgeMap = new Map(edgeCounts.map(e => [e.relationship, e.count]));

  if ((edgeMap.get('IMPLEMENTED_BY') ?? 0) === 0) {
    const endpointCount = db.queryAll<{ count: number }>(
      'SELECT COUNT(*) as count FROM nodes WHERE type = ?', ['endpoint']
    )[0]?.count ?? 0;
    if (endpointCount === 0) {
      gaps.push('IMPLEMENTED_BY edges: 0 — no endpoint nodes exist (OpenAPI parse may have failed)');
    } else {
      gaps.push('IMPLEMENTED_BY edges: 0 — edge detector may have failed silently');
    }
  }
  if ((edgeMap.get('DOCUMENTED_BY') ?? 0) === 0) {
    gaps.push('DOCUMENTED_BY edges: 0 — help-doc linker may have failed');
  }

  return gaps;
}
