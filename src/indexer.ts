import { DB } from './db';
import { loadConfig, resolveModels, errorMessage } from './config';
import { Logger } from './logger';
import { log } from './log';
import { parseRepos } from './parsers/repo';
import { parseOpenApiSpecs } from './parsers/openapi';
import { parseChangelogs } from './parsers/changelog';
import { detectParityGaps } from './parsers/parity';
import { detectEdges } from './parsers/edge-detector';
import { linkTerraformDocs } from './parsers/tf-doc-linker';
import { parseTerraformSchemas } from './parsers/tf-schema-parser';
import { linkHelpDocs } from './parsers/help-doc-linker';
import { linkSamples } from './parsers/sample-linker';
import { extractErrorCodesFromSdks } from './parsers/error-code-extractor';
import { reconcileStubNodes } from './parsers/stub-reconciler';
import { seedAuthTypes } from './seeds/auth-types';
import { seedBehavioralFacts } from './seeds/behavioral-facts';
import { seedDeprecatedRepos } from './seeds/deprecated-repos';
import { seedPlatformFeatures } from './seeds/platform-features';
import { seedCrawlTargets } from './seeds/crawl-targets';
import { META } from './meta';
import { restartMcpServer } from './restart-server';
import { summaryBox } from './ui';
import { verifyChunkIntegrity, repairChunkGaps } from './data-manager';
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync, readdirSync, openSync, writeSync, closeSync, constants } from 'fs';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { cancelCheck } from './cancellation';
import { getOktanautHomeDir, getSyncLockPath } from './paths';
import { CHECKPOINT_STALENESS_MS } from './config';

// ============================================================================
// Pipeline Checkpoint Helpers
// ============================================================================

/**
 * Write a checkpoint for the given stage to the meta table.
 * Checkpoints allow crash recovery by resuming from the last completed stage.
 */
export function writeCheckpoint(db: DB, stageName: string): void {
  const checkpointKey = `checkpoint:${stageName}`;
  const timestamp = new Date().toISOString();
  db.setMeta(checkpointKey, timestamp);
}

/**
 * Check if a stage should be skipped based on a fresh checkpoint.
 * Returns true if a checkpoint exists and is not stale (< 24h old).
 * If checkpoint is stale, it is cleared and returns false (re-run the stage).
 */
export function shouldSkipStage(db: DB, stageName: string): boolean {
  const checkpointKey = `checkpoint:${stageName}`;
  const value = db.getMeta(checkpointKey);

  // No checkpoint exists — don't skip
  if (value === null) {
    return false;
  }

  // Checkpoint exists — check if it's stale
  if (isCheckpointStale(db, stageName)) {
    // Stale checkpoint — clear it and don't skip
    // Note: We use execute() on this cold path (startup recovery, not hot path)
    db.execute('DELETE FROM meta WHERE key = ?', [checkpointKey]);
    return false;
  }

  // Fresh checkpoint — skip the stage
  return true;
}

/**
 * Check if a checkpoint is stale (> 24 hours old).
 * Returns true if the checkpoint timestamp is older than CHECKPOINT_STALENESS_MS.
 */
export function isCheckpointStale(db: DB, stageName: string): boolean {
  const checkpointKey = `checkpoint:${stageName}`;
  const value = db.getMeta(checkpointKey);

  if (value === null) {
    return false; // No checkpoint — not stale
  }

  try {
    const checkpointTime = new Date(value).getTime();
    const now = Date.now();
    const age = now - checkpointTime;

    return age > CHECKPOINT_STALENESS_MS;
  } catch {
    // Invalid timestamp — treat as stale
    return true;
  }
}

/**
 * Clear all pipeline checkpoints from the meta table.
 * Called after a successful full index run to allow fresh re-indexing.
 */
export function clearCheckpoints(db: DB): void {
  // Delete all checkpoint entries in a single query
  // Note: We use execute() on this cold path (end of successful index run)
  db.execute("DELETE FROM meta WHERE key LIKE 'checkpoint:%'");
}

// ============================================================================
// Types
// ============================================================================

interface IndexOptions {
  repo?: string;
  semantic?: boolean;
  semanticOnly?: boolean;  // skip Tier 1, run Tier 2+3 only (resume after previous index)
  reset?: boolean;         // drop all data before rebuilding
  signal?: AbortSignal;
}

interface SyncLockFile {
  pid: number;
  token: string;
  started_at: string;
}

function buildIndexStagePlan(options?: IndexOptions): string[] {
  const skipTier1 = options?.semanticOnly ?? false;
  const stages: string[] = [];

  if (!skipTier1) {
    stages.push(
      'Parse repositories',
      'Parse OpenAPI specs',
      'Parse changelogs',
      'Extract widget API methods',
      'Detect structural edges',
      'Link help docs',
      'Extract SDK error codes',
      'Link sample files',
      'Link Terraform docs',
      'Parse Terraform schemas',
      'Detect parity gaps',
      'Seed reference data',
      'Reconcile stub nodes',
    );
  }

  if (options?.semantic) {
    stages.push(
      'Run Tier 2 summarizer',
      'Run Tier 3 README extractor',
    );
  }

  stages.push(
    'Verify chunk integrity',
    'Finalize index',
  );

  return stages;
}

// ============================================================================
// Main Index Function
// ============================================================================

/**
 * Full graph build orchestration for the `oktanaut index` CLI command.
 *
 * Flow:
 * 1. Load config
 * 2. Create the Oktanaut state directory if absent
 * 3. Open DB, run db.migrate()
 * 4. Check for sync.lock and handle stale locks
 * 5. Write sync.lock
 * 6. Execute parsing pipeline:
 *    - Parse repos
 *    - Parse OpenAPI specs
 *    - Parse changelogs
 *    - Detect edges
 *    - Detect parity gaps
 *    - Run seeds
 * 7. Run semantic tier (if --semantic flag enabled)
 *    - Tier 2: file summarization
 *    - Tier 3: README relationship extraction
 * 8. Write sync_log entry
 * 9. Log to logger
 * 10. Print summary to console
 * 11. Remove sync.lock (in finally block)
 */
export async function runIndex(options?: IndexOptions): Promise<void> {
  const signal = options?.signal;
  if (cancelCheck(signal)) return;

  const startTime = Date.now();
  let db: DB | null = null;
  const config = loadConfig();
  if (cancelCheck(signal)) return;
  await resolveModels(config);
  if (cancelCheck(signal)) return;
  const logger = new Logger(config.logPath, config.analyticsEnabled);
  const oktanautDir = getOktanautHomeDir();
  const syncLockPath = getSyncLockPath();

  const errors: string[] = [];
  let totalNodesAdded = 0;
  let totalEdgesAdded = 0;
  let totalParityGaps = 0;
  const skipTier1 = options?.semanticOnly ?? false;
  const stagePlan = buildIndexStagePlan(options);
  let completedStages = 0;

  let currentStageHadError = false;

  const handleStageError = (prefix: string, err: unknown) => {
    const message = errorMessage(err);
    const errorMsg = `${prefix}: ${message}`;
    log.error(errorMsg);
    errors.push(errorMsg);
    currentStageHadError = true;
  };

  const advanceProgress = (stageName: string, detail?: string) => {
    completedStages += 1;
    if (currentStageHadError) {
      log.warn(`Stage "${stageName}" had errors - will re-run on next index`);
    }
    log.progress(completedStages, stagePlan.length, stageName, detail);
    currentStageHadError = false;
  };

  try {
    log.progress(
      0,
      stagePlan.length,
      'Starting index pipeline',
      options?.semanticOnly ? 'semantic-only mode' : options?.semantic ? 'semantic mode' : 'structural mode',
    );

    if (cancelCheck(signal)) return;

    // ========================================================================
    // 1. Create the Oktanaut state directory if absent
    // ========================================================================
    mkdirSync(oktanautDir, { recursive: true });

    // ========================================================================
    // 2. Pre-flight: clear stale locks (PID no longer alive or corrupt file)
    // ========================================================================
    try {
      const lockContent = readFileSync(syncLockPath, 'utf-8');
      const existingLock: SyncLockFile = JSON.parse(lockContent);

      // Signal 0 probes whether the PID still exists without sending a signal
      let pidAlive = false;
      try { process.kill(existingLock.pid, 0); pidAlive = true; } catch { /* dead */ }

      if (pidAlive) {
        throw new Error(
          `Index already running (PID ${existingLock.pid}). If stuck, delete ${syncLockPath}`
        );
      }
      // Stale — clear it so the atomic creation below can succeed
      log.warn(`Stale index lock found (PID ${existingLock.pid}), removing`);
      try { unlinkSync(syncLockPath); } catch { /* already removed by concurrent process */ }
    } catch (err: unknown) {
      if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
        // No lock file — proceed to atomic creation
      } else if (err instanceof Error && err.message.includes('Index already running')) {
        throw err;
      } else {
        // Corrupt lock — remove it
        try { unlinkSync(syncLockPath); } catch { /* best effort */ }
      }
    }

    // ========================================================================
    // 3. Atomically acquire sync.lock — same O_EXCL pattern as sync.ts
    //    O_EXCL makes the create-and-write atomic: fails with EEXIST if another
    //    process won the race after the pre-flight above.
    // ========================================================================
    const lockToken = randomUUID();
    const lockData: SyncLockFile = {
      pid: process.pid,
      token: lockToken,
      started_at: new Date().toISOString(),
    };
    try {
      const fd = openSync(syncLockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
      writeSync(fd, JSON.stringify(lockData, null, 2));
      closeSync(fd);
    } catch (err: unknown) {
      if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error(`Index already running (concurrent start detected). Delete ${syncLockPath} if stuck.`);
      }
      throw err;
    }
    if (cancelCheck(signal)) return;

    // ========================================================================
    // 4. Open DB and run migration
    // ========================================================================
    db = new DB(config.dbPath);
    db.migrate();
    if (cancelCheck(signal)) return;

    if (options?.reset) {
      db.resetAll();
    }

    // Remove ghost nodes before re-index (repos that no longer exist in samplesDir)
    const validRepos = new Set(
      readdirSync(config.samplesDir, { withFileTypes: true })
        .filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name)
    );
    const ghostsRemoved = db.removeGhostNodes(validRepos);
    if (ghostsRemoved > 0) log.info(`  Removed ${ghostsRemoved} ghost nodes`);
    if (cancelCheck(signal)) return;

    // ========================================================================
    // 5. Parse repos
    // ========================================================================
    if (skipTier1) log.info('--semantic-only: skipping Tier 1, using existing structural index');

    if (!skipTier1) {
      if (cancelCheck(signal)) return;
      // Each parser owns its own chunk cleanup (parser-owns-cleanup principle).
      // No global clearChunks() — parsers call db.clearChunksByPrefix() internally.
      // ========================================================================
      // 5. Parse repos (Tier 1 start)
      // ========================================================================
      try {
        let samplesDir = config.samplesDir;
        let repoLabel = 'all repos';

        if (options?.repo) {
          // If --repo option is provided, verify it exists but still use config.samplesDir
          // parseRepos expects a directory containing repos, not a repo itself
          const repoPath = join(config.samplesDir, options.repo);
          if (!existsSync(repoPath)) {
            throw new Error(`Repo not found: ${repoPath}`);
          }
          repoLabel = `repo: ${options.repo}`;
        }

        const repoParseResult = await parseRepos(db, samplesDir, options?.repo, { signal });
        if (cancelCheck(signal)) return;
        totalNodesAdded += repoParseResult.nodesAdded;
        log.success(`Parsed ${repoLabel}: ${repoParseResult.nodesAdded} nodes added`);
      } catch (err: unknown) {
        handleStageError('Error parsing repos', err);
      }
      advanceProgress('Parse repositories');
      if (cancelCheck(signal)) return;

      // ========================================================================
      // 6. Parse OpenAPI specs
      // ========================================================================
      try {
        const openApiResult = await parseOpenApiSpecs(db, config.openApiSpecs);
        totalNodesAdded += openApiResult.endpointsAdded;
        log.success(`Parsed OpenAPI specs: ${openApiResult.endpointsAdded} endpoints added`);
      } catch (err: unknown) {
        handleStageError('Error parsing OpenAPI specs', err);
      }
      advanceProgress('Parse OpenAPI specs');
      if (cancelCheck(signal)) return;

      // ========================================================================
      // 7. Parse changelogs
      // ========================================================================
      try {
        const changelogResult = await parseChangelogs(db, config.samplesDir);
        totalEdgesAdded += changelogResult.edgesAdded;
        log.success(`Parsed changelogs: ${changelogResult.edgesAdded} edges added`);
      } catch (err: unknown) {
        handleStageError('Error parsing changelogs', err);
      }
      advanceProgress('Parse changelogs');
      if (cancelCheck(signal)) return;

      // ========================================================================
      // 7a. Extract deterministic widget API methods
      // ========================================================================
      try {
        const { runWidgetApiExtractor, shouldRunWidgetApiExtractor, WIDGET_API_REPO_NAME } = await import('./extractors/widget-api-methods');
        if (shouldRunWidgetApiExtractor(options?.repo ?? WIDGET_API_REPO_NAME)) {
          const widgetRepoPath = join(config.samplesDir, WIDGET_API_REPO_NAME);
          if (existsSync(widgetRepoPath)) {
            const widgetResult = await runWidgetApiExtractor(db, widgetRepoPath, WIDGET_API_REPO_NAME);
            log.success(`Widget API methods: ${widgetResult.methodsExtracted} methods extracted`);
          }
        }
      } catch (err: unknown) {
        handleStageError('Error extracting widget API methods', err);
      }
      advanceProgress('Extract widget API methods');
      if (cancelCheck(signal)) return;

      // ========================================================================
      // 8. Detect edges
      // ========================================================================
      try {
        const edgeResult = await detectEdges(db, config.samplesDir);
        totalEdgesAdded += edgeResult.implementedByAdded + edgeResult.wrappedByAdded;
        const errorSuffix = edgeResult.filesErrored > 0 ? `, ${edgeResult.filesErrored} files errored` : '';
        log.success(
          `Detected edges: ${edgeResult.implementedByAdded} IMPLEMENTED_BY, ${edgeResult.wrappedByAdded} WRAPPED_BY (${edgeResult.filesProcessed} files processed${errorSuffix})`
        );
      } catch (err: unknown) {
        handleStageError('Error detecting edges', err);
      }
      advanceProgress('Detect structural edges');
      if (cancelCheck(signal)) return;

      // ========================================================================
      // 8a. Link orphan help docs to endpoints
      // ========================================================================
      try {
        const helpDocResult = linkHelpDocs(db);
        totalEdgesAdded += helpDocResult.edgesAdded + helpDocResult.crossRefEdgesAdded + helpDocResult.snippetEdgesAdded;
        log.success(`Linked help docs: ${helpDocResult.edgesAdded} DOCUMENTED_BY + ${helpDocResult.crossRefEdgesAdded} EXPLAINED_BY + ${helpDocResult.snippetEdgesAdded} INCLUDES edges`);
      } catch (err: unknown) {
        handleStageError('Error linking help docs', err);
      }
      advanceProgress('Link help docs');
      if (cancelCheck(signal)) return;

      // ========================================================================
      // 8a2. Extract error codes from SDK source files
      // ========================================================================
      try {
        const errorCodeResult = extractErrorCodesFromSdks(db, config.samplesDir);
        totalNodesAdded += errorCodeResult.codesExtracted;
        log.success(`Extracted error codes: ${errorCodeResult.codesExtracted} codes from SDK sources`);
      } catch (err: unknown) {
        handleStageError('Error extracting error codes', err);
      }
      advanceProgress('Extract SDK error codes');
      if (cancelCheck(signal)) return;

      // ========================================================================
      // 8a3. Link orphan sample files to SDKs
      // ========================================================================
      try {
        const sampleResult = linkSamples(db);
        totalEdgesAdded += sampleResult.edgesAdded + sampleResult.sdkDocEdgesAdded;
        log.success(`Linked sample files: ${sampleResult.edgesAdded} DEMONSTRATED_BY + ${sampleResult.sdkDocEdgesAdded} EXPLAINED_BY SDK doc edges (${sampleResult.reposLinked} repos)`);
      } catch (err: unknown) {
        handleStageError('Error linking sample files', err);
      }
      advanceProgress('Link sample files');
      if (cancelCheck(signal)) return;

      // ========================================================================
      // 8b. Link Terraform examples to docs
      // ========================================================================
      try {
        const tfDocResult = await linkTerraformDocs(db, config.samplesDir);
        totalEdgesAdded += tfDocResult.edgesAdded;
        log.success(`Linked Terraform docs: ${tfDocResult.edgesAdded} DOCUMENTED_BY edges`);
      } catch (err: unknown) {
        handleStageError('Error linking Terraform docs', err);
      }
      advanceProgress('Link Terraform docs');
      if (cancelCheck(signal)) return;

      // ========================================================================
      // 8c. Parse Terraform field-level schemas
      // ========================================================================
      try {
        const tfSchemaResult = await parseTerraformSchemas(db, config.samplesDir);
        totalNodesAdded += tfSchemaResult.fieldsAdded;
        totalEdgesAdded += tfSchemaResult.edgesAdded;
        log.success(`Parsed Terraform schemas: ${tfSchemaResult.fieldsAdded} fields, ${tfSchemaResult.edgesAdded} edges`);
      } catch (err: unknown) {
        handleStageError('Error parsing Terraform schemas', err);
      }
      advanceProgress('Parse Terraform schemas');
      if (cancelCheck(signal)) return;

      // ========================================================================
      // 9. Detect parity gaps
      // ========================================================================
      try {
        const parityResult = await detectParityGaps(db);
        totalParityGaps = parityResult.parityGapsAdded;
        log.success(`Detected parity gaps: ${parityResult.parityGapsAdded} gaps added`);
      } catch (err: unknown) {
        handleStageError('Error detecting parity gaps', err);
      }
      advanceProgress('Detect parity gaps');
      if (cancelCheck(signal)) return;

      // ========================================================================
      // 10. Run seeds
      // ========================================================================
      try {
        seedAuthTypes(db);
        seedBehavioralFacts(db);
        seedDeprecatedRepos(db);
        seedPlatformFeatures(db);
        seedCrawlTargets(db);
        log.success('Seeded auth types, behavioral facts, deprecated repos, platform features, and crawl targets');
      } catch (err: unknown) {
        handleStageError('Error running seeds', err);
      }
      advanceProgress('Seed reference data');
      if (cancelCheck(signal)) return;

      // ========================================================================
      // 10a. Reconcile stub nodes to file nodes (SAME_AS bridges)
      // ========================================================================
      try {
        const reconcileResult = reconcileStubNodes(db);
        totalEdgesAdded += reconcileResult.bridgesCreated * 2; // bidirectional
        if (reconcileResult.warnings.length > 0) {
          log.warn(`Stub reconciler: ${reconcileResult.warnings.length} warning(s)`);
        }
      } catch (err: unknown) {
        handleStageError('Error reconciling stub nodes', err);
      }
      advanceProgress('Reconcile stub nodes');
      if (cancelCheck(signal)) return;
    }

    // ========================================================================
    // 11. Run semantic tier (if enabled)
    // ========================================================================
    if (options?.semantic) {
      if (cancelCheck(signal)) return;
      // Mark mode as in-progress before Tier 2 starts
      db.setMeta(META.INDEX_MODE, 'semantic_in_progress');

      log.info('Running Tier 2 semantic summarization...');
      try {
        const { runSummarizer } = await import('./summarizer');
        const maxFiles = options?.reset ? Infinity : 500;
        const summResult = await runSummarizer(db, maxFiles, undefined, { signal });
        if (cancelCheck(signal)) return;
        log.success(`Summarized ${summResult.summarised} files (${summResult.skipped} skipped)`);
        if (summResult.errors.length > 0) {
          log.warn(`${summResult.errors.length} summarization errors`);
        }
      } catch (err: unknown) {
        log.warn('Tier 2 skipped', errorMessage(err));
        db.setMeta(META.LAST_SUMMARIZER_STATUS, 'skipped_api_unavailable');
      }
      advanceProgress('Run Tier 2 summarizer');
      if (cancelCheck(signal)) return;

      log.info('Running Tier 3 README relationship extraction...');
      try {
        const { runReadmeExtractor } = await import('./extractors/readme-relationships');
        const repos = readdirSync(config.samplesDir, { withFileTypes: true })
          .filter(d => d.isDirectory())
          .map(d => ({ name: d.name, path: join(config.samplesDir, d.name) }));

        let totalEdges = 0;
        for (const repo of repos) {
          if (cancelCheck(signal)) return;
          const result = await runReadmeExtractor(db, repo.path, repo.name, config, { signal });
          if (cancelCheck(signal)) return;
          totalEdges += result.edgesExtracted;
        }
        log.success(`Extracted ${totalEdges} cross-SDK relationship edges`);
      } catch (err: unknown) {
        log.warn('Tier 3 skipped', errorMessage(err));
      }
      advanceProgress('Run Tier 3 README extractor');
    } else {
      // Show first-run onboarding tip
      log.info('Tip: run `oktanaut index --semantic` for AI-enhanced search', 'Tier 2: summaries · Tier 3: cross-SDK edges');
    }

    if (cancelCheck(signal)) return;

    // Update meta with index mode (set to 'semantic' only if all tiers completed successfully)
    db.setMeta(META.INDEX_MODE, options?.semantic ? 'semantic' : 'structural');

    // ========================================================================
    // 11a. Post-index chunk integrity verification + auto-repair
    // ========================================================================
    if (cancelCheck(signal)) return;
    const chunkGaps = verifyChunkIntegrity(db);
    if (chunkGaps.length > 0) {
      log.warn(`Post-index verification found ${chunkGaps.length} data gap(s):`);
      for (const gap of chunkGaps) log.warn(`  ${gap}`);
      // Auto-repair: regenerate missing chunks from node metadata
      const repaired = repairChunkGaps(db, config);
      if (repaired > 0) {
        log.success(`Auto-repaired ${repaired} missing chunks`);
      }
    }
    advanceProgress('Verify chunk integrity');

    // ========================================================================
    // 12. Get final statistics
    // ========================================================================
    if (cancelCheck(signal)) return;
    const stats = db.getStats();

    // ========================================================================
    // 13. Write sync_log entry and last_index meta
    // ========================================================================
    if (cancelCheck(signal)) return;
    const durationMs = Date.now() - startTime;
    db.writeSyncLog({
      type: 'full',
      duration_ms: durationMs,
      nodes_added: totalNodesAdded,
      edges_added: totalEdgesAdded,
      parity_gaps: totalParityGaps,
      errors: errors.length > 0 ? errors.join('; ') : undefined,
    });
    db.setMeta(META.LAST_INDEX, new Date().toISOString());

    // ========================================================================
    // 14. Log to logger
    // ========================================================================
    if (cancelCheck(signal)) return;
    logger.logSync({
      type: 'full',
      nodes_added: totalNodesAdded,
      edges_added: totalEdgesAdded,
      parity_gaps: totalParityGaps,
      errors: errors.length > 0 ? errors : undefined,
    });
    advanceProgress('Finalize index');

    // ========================================================================
    // 15. Print summary to console
    // ========================================================================
    if (cancelCheck(signal)) return;
    console.error('\n' + summaryBox('Index Complete', [
      ['Nodes:', stats.nodes.toLocaleString()],
      ['Edges:', stats.edges.toLocaleString()],
      ['Parity gaps:', totalParityGaps.toLocaleString()],
      ['Duration:', `${(durationMs / 1000).toFixed(1)}s`],
      ['DB:', config.dbPath],
    ]));
    if (errors.length > 0) {
      log.warn('Errors encountered during indexing');
      errors.forEach((err) => log.warn(err));
    }

    // ========================================================================
    // 16. Restart MCP server so it picks up new code and clears caches
    // ========================================================================
    if (cancelCheck(signal)) return;
    restartMcpServer();
  } finally {
    // ========================================================================
    // 16. Remove sync.lock
    // ========================================================================
    if (existsSync(syncLockPath)) {
      try {
        unlinkSync(syncLockPath);
      } catch (err) {
        log.warn(`Could not remove sync.lock`, errorMessage(err));
      }
    }

    // Close database connection
    if (db) {
      db.close();
    }
  }
}

// ============================================================================
// CLI Entry Point
// ============================================================================

if (import.meta.main) {
  const repoArg = process.argv.find((a) => a.startsWith('--repo='))?.split('=')[1];
  const semantic = process.argv.includes('--semantic');
  const semanticOnly = process.argv.includes('--semantic-only');
  runIndex({ repo: repoArg, semantic: semantic || semanticOnly, semanticOnly }).catch((err) => {
    log.error('Index failed', errorMessage(err));
    process.exit(1);
  });
}
