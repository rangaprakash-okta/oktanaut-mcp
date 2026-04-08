import { DB } from './db';
import {
  loadConfig,
  resolveModels,
  errorMessage,
  KAIZEN_URL_CHECK_BATCH_SIZE,
  KAIZEN_URL_CHECK_TIMEOUT_MS,
  KAIZEN_URL_RECHECK_404_MS,
  KAIZEN_URL_RECHECK_ERROR_MS,
  KAIZEN_URL_RECHECK_OK_MS,
  KAIZEN_URL_STALE_CONFIDENCE_DECAY,
  SDK_EDGE_DECAY_REASON,
  SDK_EDGE_DECAY_STALE_THRESHOLD,
  SDK_EDGE_DECAY_STEP,
  SDK_EDGE_DECAY_TARGET_CONFIDENCE,
  SDK_EDGE_DECAY_WINDOW_MS,
  SDK_EDGE_DECAY_WINDOW_DAYS,
} from './config';
import type { OktanautConfig } from './config';
import { Logger } from './logger';
import { log } from './log';
import { parseRepos } from './parsers/repo';
import { parseChangelogs } from './parsers/changelog';
import { detectEdges } from './parsers/edge-detector';
import { detectParityGaps } from './parsers/parity';
import { META, parseIndexMode } from './meta';
import { restartMcpServer } from './restart-server';
import { summaryBox } from './ui';
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync, readdirSync, openSync, writeSync, closeSync, constants } from 'fs';
import { dirname, join } from 'path';
import { execSync } from 'node:child_process';
import { randomUUID } from 'crypto';
import { estimateSyncCost } from './llm';
import { confirm as inquirerConfirm } from '@inquirer/prompts';
import { seedRepoTiers } from './seeds/repo-tiers';
import { basename } from 'path';
import chalk from 'chalk';
import { getOktanautHomeDir, getSyncLockPath as getSharedSyncLockPath } from './paths';
import { refreshOpenApiGraph } from './openapi-refresh';

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Sleep for a given number of milliseconds
 */
export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function countParserOwnedOpenApiEndpoints(db: DB): number {
  return db.queryAll<{ count: number }>(
    `SELECT COUNT(*) as count
     FROM nodes
     WHERE type = 'endpoint' AND source = 'openapi' AND id LIKE 'endpoint:%'`
  )[0]?.count ?? 0;
}

function isMetaStale(timestamp: string | null, thresholdMs: number): boolean {
  if (!timestamp) return true;

  const parsed = new Date(timestamp).getTime();
  if (Number.isNaN(parsed)) return true;

  return (Date.now() - parsed) > thresholdMs;
}

function shouldRefreshOpenApi(db: DB, config: OktanautConfig): boolean {
  const thresholdMs = config.dataManager.refreshThresholds.openapi;
  if (thresholdMs <= 0) return false;
  if (countParserOwnedOpenApiEndpoints(db) === 0) return true;
  return isMetaStale(db.getMeta(META.LAST_REFRESH_OPENAPI), thresholdMs);
}

function countParityGaps(db: DB): number {
  return db.queryAll<{ count: number }>(
    `SELECT COUNT(*) as count FROM edges WHERE relationship = 'PARITY_GAP'`
  )[0]?.count ?? 0;
}

/**
 * Check if --yes flag is present in process args (for CI/non-interactive use)
 */
export function hasYesFlag(): boolean {
  return process.argv.includes('--yes') || process.argv.includes('-y');
}

/**
 * Check if --all flag is present (bypass tiering, sync every repo)
 */
export function hasAllFlag(): boolean {
  return process.argv.includes('--all');
}

/**
 * Get the PID-based lock file path
 */
export function getLockFilePath(): string {
  return getSharedSyncLockPath();
}

/**
 * Write sync.lock with PID, UUID token, and timestamp using atomic creation.
 * Returns token for later ownership verification.
 */
export function acquireLock(): string {
  const lockPath = getLockFilePath();
  const lockDir = dirname(lockPath);
  mkdirSync(lockDir, { recursive: true });

  // Check for stale lock first (before attempting to create)
  if (existsSync(lockPath)) {
    try {
      const data = JSON.parse(readFileSync(lockPath, 'utf-8')) as { pid: number; token: string; started_at: string };
      let pidAlive = false;
      try {
        process.kill(data.pid, 0);
        pidAlive = true;
      } catch {
        pidAlive = false;
      }
      if (pidAlive) {
        throw new Error(`Sync already running (PID ${data.pid}). Delete ${lockPath} if stuck.`);
      }
      // Stale lock — remove it
      log.warn(`Stale sync lock (PID ${data.pid}), removing`);
      unlinkSync(lockPath);
    } catch (err: unknown) {
      const errMsg = errorMessage(err);
      if (errMsg.includes('Sync already running')) throw err;
      // Corrupt lock file — remove it
      try { unlinkSync(lockPath); } catch (cleanupErr: unknown) {
        log.error('Failed to remove corrupt lock file', cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr));
      }
    }
  }

  // Atomically create lock file — fails if another process created it between our check and now
  const token = randomUUID();
  const lockData = JSON.stringify({ pid: process.pid, token, started_at: new Date().toISOString() });
  try {
    const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    writeSync(fd, lockData);
    closeSync(fd);
  } catch (err: unknown) {
    if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`Sync already running (concurrent start detected). Delete ${lockPath} if stuck.`);
    }
    throw err;
  }
  return token;
}

/**
 * Remove sync.lock, verifying token ownership before unlinking
 */
export function releaseLock(token: string): void {
  const lockPath = getLockFilePath();
  try {
    if (existsSync(lockPath)) {
      const data = JSON.parse(readFileSync(lockPath, 'utf-8')) as { pid: number; token: string };
      // Only release if WE own this lock (token matches)
      if (data.token === token) {
        unlinkSync(lockPath);
        log.info(`Released sync lock (PID ${data.pid})`);
      } else {
        log.warn(`Lock token mismatch — lock was taken over, not releasing`);
      }
    }
  } catch (err: unknown) {
    // Ignore errors during cleanup, but log them
    log.error('Error during lock release cleanup', errorMessage(err));
  }
}

/**
 * Get the current HEAD SHA for a repo, or empty string if unavailable
 */
export function getHeadSha(repoDir: string): string {
  try {
    return execSync('git rev-parse HEAD', {
      cwd: repoDir,
      timeout: 5000,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return '';
  }
}

/**
 * Get list of files that changed between prevSha and HEAD.
 * Using explicit SHAs avoids reflog dependency (works on shallow clones).
 */
export function getChangedFiles(repoDir: string, prevSha: string): string[] {
  if (!prevSha) return [];
  try {
    const output = execSync(`git diff --name-only ${prevSha} HEAD`, {
      cwd: repoDir,
      timeout: 10000,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return output.trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Get list of all direct subdirectories in samplesDir (each is a repo)
 */
export function getRepoDirs(samplesDir: string): string[] {
  try {
    const entries = readdirSync(samplesDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => join(samplesDir, entry.name));
  } catch (err: unknown) {
    const errMsg = errorMessage(err);
    log.error(`Error reading samplesDir`, errMsg);
    return [];
  }
}

/**
 * Pull a single repo and return success status
 */
export function pullRepo(repoDir: string): Promise<boolean> {
  return Promise.resolve().then(() => {
    try {
      execSync('git pull --ff-only', {
        cwd: repoDir,
        timeout: 30000,
        stdio: 'pipe',
      });
      return true;
    } catch (err) {
      log.error(`Failed to pull ${repoDir}`, String(err));
      return false;
    }
  });
}


/**
 * Run Kaizen self-healing checks:
 * 1. Detect stale URLs (404 responses)
 * 2. Decay confidence for old auto-extracted edges
 * 3. Detect orphan nodes with no edges
 */
export async function runKaizen(db: DB): Promise<{ staleUrls: number; decayed: number; orphans: number }> {
  let staleUrls = 0;
  let decayed = 0;
  let orphans = 0;

  // 1. Stale URL detection
  // Validate only due URLs, deduped by URL rather than by help_doc node.
  const dueUrls = db.getDueHelpDocUrls(KAIZEN_URL_CHECK_BATCH_SIZE, new Date().toISOString());
  for (const urlState of dueUrls) {
    const checkedAtMs = Date.now();
    const checkedAt = new Date(checkedAtMs).toISOString();
    const docIds = db.getHelpDocIdsByUrl(urlState.url);
    if (docIds.length === 0) continue;

    try {
      const res = await fetch(urlState.url, {
        method: 'HEAD',
        signal: AbortSignal.timeout(KAIZEN_URL_CHECK_TIMEOUT_MS),
      });

      if (res.status === 404) {
        const nextCheckAt = new Date(checkedAtMs + KAIZEN_URL_RECHECK_404_MS).toISOString();
        const newlyStale = urlState.last_status !== 404;

        db.transaction(() => {
          if (newlyStale) {
            const edges = db.getEdgeRefsForNodeIds(docIds);
            for (const edge of edges) {
              db.flagStaleEdge(edge.from_id, edge.to_id, edge.relationship, 'url_404');
              db.execute(
                `UPDATE edges SET confidence = MAX(0.0, confidence - ?) WHERE from_id = ? AND to_id = ? AND relationship = ?`,
                [KAIZEN_URL_STALE_CONFIDENCE_DECAY, edge.from_id, edge.to_id, edge.relationship]
              );
            }
            staleUrls++;
          }

          db.recordUrlHealthSuccess(urlState.url, 404, checkedAt, nextCheckAt, checkedAt);
        });
        continue;
      }

      if (res.status >= 400) {
        const nextCheckAt = new Date(checkedAtMs + KAIZEN_URL_RECHECK_ERROR_MS).toISOString();
        db.recordUrlHealthError(urlState.url, `http_${res.status}`, checkedAt, nextCheckAt);
        continue;
      }

      const nextCheckAt = new Date(checkedAtMs + KAIZEN_URL_RECHECK_OK_MS).toISOString();
      db.transaction(() => {
        if (urlState.last_status === 404) {
          db.clearStaleEdgesForNodeIds(docIds, 'url_404');
        }
        db.recordUrlHealthSuccess(urlState.url, res.status, checkedAt, nextCheckAt, null);
      });
    } catch (err) {
      const nextCheckAt = new Date(checkedAtMs + KAIZEN_URL_RECHECK_ERROR_MS).toISOString();
      db.recordUrlHealthError(urlState.url, errorMessage(err), checkedAt, nextCheckAt);
    }
  }

  // 2. Confidence decay for old auto-extracted edges — proportional to age
  const cutoff = new Date(Date.now() - SDK_EDGE_DECAY_WINDOW_MS).toISOString();
  const oldEdges = db.queryAll<{ from_id: string; to_id: string; relationship: string; confidence: number; detected_at: string }>(
    `SELECT from_id, to_id, relationship, confidence, detected_at FROM edges
     WHERE source = 'sdk' AND confidence = ? AND detected_at < ?`,
    [SDK_EDGE_DECAY_TARGET_CONFIDENCE, cutoff]
  );
  const now = new Date();
  const decayWindowDays = SDK_EDGE_DECAY_WINDOW_DAYS; // 180 days
  for (const edge of oldEdges) {
    // Calculate age-proportional decay: recent edges (< 30 days) get ~0 decay, 180-day edges get full decay
    const detectedAt = new Date(edge.detected_at);
    const ageDays = (now.getTime() - detectedAt.getTime()) / (1000 * 60 * 60 * 24);
    const ageRatio = Math.min(ageDays / decayWindowDays, 1.0);
    const decay = SDK_EDGE_DECAY_STEP * ageRatio;
    const newConf = Math.max(0.0, edge.confidence - decay);

    db.execute(
      `UPDATE edges SET confidence = ? WHERE from_id = ? AND to_id = ? AND relationship = ?`,
      [newConf, edge.from_id, edge.to_id, edge.relationship]
    );
    if (newConf < SDK_EDGE_DECAY_STALE_THRESHOLD) {
      db.flagStaleEdge(
        edge.from_id,
        edge.to_id,
        edge.relationship as import('./db').RelationshipType,
        SDK_EDGE_DECAY_REASON,
      );
    }
    decayed++;
  }

  // 3. Orphan detection (nodes with no edges)
  const orphanRows = db.queryAll<{ count: number }>(
    `SELECT COUNT(*) as count FROM nodes n
     WHERE NOT EXISTS (SELECT 1 FROM edges e WHERE e.from_id = n.id OR e.to_id = n.id)`
  );
  orphans = orphanRows[0]?.count ?? 0;

  return { staleUrls, decayed, orphans };
}

/**
 * Print cost estimate and optionally prompt for confirmation
 * Returns true if sync should proceed, false if user declined
 */
export async function confirmSyncCost(
  config: OktanautConfig,
  db: DB,
  changedFilesByRepo: Map<string, string[]>
): Promise<boolean> {
  // LLM calls only happen in semantic mode with a valid API key
  const indexMode = parseIndexMode(db.getMeta(META.INDEX_MODE));
  const isSemantic = indexMode === 'semantic' && !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

  console.error(`\n${chalk.bold('Oktanaut Sync — Cost Estimate')}`);

  if (!isSemantic) {
    console.error(`  ${chalk.cyan('Mode:')} structural ${chalk.dim('(no LLM calls)')}`);
    console.error(`  ${chalk.dim('─────────────────────────────────────────────────')}`);
    console.error(`  ${chalk.cyan('Estimated total:')}  ${chalk.dim('~$0.000')}\n`);
  } else {
    // In semantic mode, count what will actually be re-processed (reuse already-computed map)
    let changedFilesCount = 0;
    let reposWithDocChanges = 0;
    for (const files of changedFilesByRepo.values()) {
      changedFilesCount += files.length;
      if (files.some(f => f === 'README.md' || f === 'CHANGELOG.md' || f === 'MIGRATION.md')) {
        reposWithDocChanges++;
      }
    }

    // Pattern extractor runs during `bun run crawl`, not sync — excluded here
    const estimate = estimateSyncCost(config, changedFilesCount, reposWithDocChanges, 0);

    console.error(`  ${chalk.cyan('Summarizer:')}       ${changedFilesCount} changed files  ×  haiku  ≈  ${chalk.yellow(`$${estimate.breakdown.summarize.toFixed(3)}`)}`);
    console.error(`  ${chalk.cyan('Readme extractor:')} ${reposWithDocChanges} repos w/ doc changes  ×  3  ×  haiku  ≈  ${chalk.yellow(`$${estimate.breakdown['extract-edges'].toFixed(3)}`)}`);
    console.error(`  ${chalk.dim('─────────────────────────────────────────────────')}`);
    console.error(`  ${chalk.cyan('Estimated total:')}  ${chalk.yellow(`~$${estimate.totalUsd.toFixed(3)}`)}\n`);
  }

  if (hasYesFlag()) {
    return true;
  }

  // Interactive prompt
  return inquirerConfirm({ message: 'Proceed?', default: false });
}

// ============================================================================
// Main Sync Function
// ============================================================================

export async function runSync(options?: { skipPrompt?: boolean; syncAll?: boolean }): Promise<void> {
  const startTime = Date.now();
  const config = loadConfig();
  await resolveModels(config);
  const oktanautDir = getOktanautHomeDir();
  mkdirSync(oktanautDir, { recursive: true });

  const db = new DB(config.dbPath);
  db.migrate();

  const logger = new Logger(config.logPath, config.analyticsEnabled);

  // Acquire lock
  let lockToken = '';
  lockToken = acquireLock();

  try {
    // Step 1: Get repo directories
    const allRepoDirs = getRepoDirs(config.samplesDir);
    if (allRepoDirs.length === 0) {
      log.warn('No repos found in samplesDir');
      return;
    }

    // Step 1.5: Ensure repo tiers are seeded, and auto-add untracked repos
    const existingTiers = db.getAllTiers();
    if (existingTiers.length === 0) {
      log.info('Seeding repo tiers...');
      const { seeded } = seedRepoTiers(db);
      log.info(`Seeded ${seeded} repo tiers`);
    }
    const trackedNames = new Set(db.getAllTiers().map(t => t.repoName));
    for (const repoDir of allRepoDirs) {
      const name = basename(repoDir);
      if (!trackedNames.has(name)) {
        db.setTier(name, 'active');
        log.info(`  Added untracked repo as active: ${name}`);
      }
    }

    // Step 1.6: Filter repos by tier unless --all
    const syncAll = hasAllFlag() || options?.syncAll;
    let repoDirsToSync: string[];

    if (syncAll) {
      repoDirsToSync = allRepoDirs;
      log.info(`Syncing all ${repoDirsToSync.length} repos (--all)`);
    } else {
      const dueRepoNames = new Set(db.getReposDueForSync());
      repoDirsToSync = allRepoDirs.filter(dir => dueRepoNames.has(basename(dir)));
      const skipped = allRepoDirs.length - repoDirsToSync.length;
      log.info(`Found ${allRepoDirs.length} repos, ${repoDirsToSync.length} due for sync (${skipped} skipped by tier)`);
    }

    if (repoDirsToSync.length === 0) {
      log.warn('No repos due for sync — all are up to date per tier schedule.');
      return;
    }

    // Step 2: Snapshot HEAD SHAs before pulling, then pull due repos
    log.info('Pulling repos...');
    const prevShas = new Map<string, string>();
    for (const repoDir of repoDirsToSync) {
      prevShas.set(repoDir, getHeadSha(repoDir));
    }

    let reposSuccessful = 0;
    const BATCH_SIZE = 10;
    for (let i = 0; i < repoDirsToSync.length; i += BATCH_SIZE) {
      const batch = repoDirsToSync.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(batch.map((repoDir) => pullRepo(repoDir)));
      reposSuccessful += results.filter(Boolean).length;
    }
    log.info(`Successfully pulled ${reposSuccessful}/${repoDirsToSync.length} repos`);

    // Step 3: Compute changed files once using stable prevSha..HEAD diffs
    const changedFilesByRepo = new Map<string, string[]>();
    for (const repoDir of repoDirsToSync) {
      const files = getChangedFiles(repoDir, prevShas.get(repoDir) ?? '');
      if (files.length > 0) changedFilesByRepo.set(repoDir, files);
    }
    const changedRepos = Array.from(changedFilesByRepo.keys());
    const changedRepoNames = changedRepos.map(repoDir => basename(repoDir));
    const changedFilesByRepoName = new Map(
      changedRepos.map(repoDir => [basename(repoDir), changedFilesByRepo.get(repoDir) ?? []] as const),
    );
    log.info(`Detected ${changedRepos.length} repos with changes`);
    const openApiDue = shouldRefreshOpenApi(db, config);

    // Step 3.5: Record sync results for tier tracking
    for (const repoDir of repoDirsToSync) {
      const repoName = basename(repoDir);
      const hadChanges = changedFilesByRepo.has(repoDir);
      db.recordSyncResult(repoName, hadChanges);
    }

    // Step 4: Fast exit if nothing changed and OpenAPI is still fresh
    if (changedRepos.length === 0 && !openApiDue) {
      log.success('Nothing to sync — all repos up to date');
      // Still run auto-promote/demote since we recorded sync results
      const tierChanges = db.autoPromoteDemote();
      if (tierChanges > 0) log.info(`Tier adjustments: ${tierChanges} repos`);

      const duration = Date.now() - startTime;
      logger.logSync({
        type: 'incremental',
        repos: repoDirsToSync.length,
        changed: 0,
        nodes_added: 0,
        edges_added: 0,
        parity_gaps: 0,
      });
      db.writeSyncLog({
        type: 'incremental',
        duration_ms: duration,
        repos_processed: repoDirsToSync.length,
        nodes_added: 0,
        edges_added: 0,
        parity_gaps: 0,
      });
      return;
    }

    // Step 4.5: Show cost estimate and prompt (unless --yes or skipPrompt)
    if (!options?.skipPrompt && changedRepos.length > 0) {
      const confirmed = await confirmSyncCost(config, db, changedFilesByRepo);
      if (!confirmed) {
        log.warn('Sync cancelled.');
        return;
      }
    }

    // Step 5: Re-run parseRepos for changed repos only
    log.info('Re-parsing changed repos...');
    let totalNodesAdded = 0;
    let totalEdgesAdded = 0;
    const gapsBefore = (changedRepos.length > 0 || openApiDue) ? countParityGaps(db) : 0;
    let parityRan = false;
    let parityGapsCount = 0;

    for (const repoDir of changedRepos) {
      try {
        // Parser-owns-cleanup: each parser clears its own chunks internally.
        // No centralized clearChunksForRepo() needed here.
        const repoName = basename(repoDir);
        const repoResult = await parseRepos(db, config.samplesDir, repoName);
        totalNodesAdded += repoResult.nodesAdded;
        log.info(`Parsed ${repoDir}: ${repoResult.nodesAdded} nodes, ${repoResult.chunksAdded} chunks`);
      } catch (err: unknown) {
        const errMsg = errorMessage(err);
        log.error(`Error parsing ${repoDir}`, errMsg);
      }
    }

    // Step 6: Refresh OpenAPI only when it is due. If endpoint IDs changed, this
    // stage owns the required global edge invalidation and may defer parity until
    // repo-derived changelog/widget producers have been reconciled.
    let openApiInvalidationHandled = false;
    let forceGlobalParity = false;
    if (openApiDue) {
      log.info('Refreshing OpenAPI specs...');
      try {
        const deferOpenApiParity = changedRepoNames.length > 0;
        const openApiResult = await refreshOpenApiGraph(
          db,
          config.samplesDir,
          config.openApiSpecs,
          { skipParity: deferOpenApiParity },
        );
        totalNodesAdded += openApiResult.endpointsAdded;
        totalEdgesAdded += openApiResult.implementedByAdded + openApiResult.wrappedByAdded;
        db.setMeta(META.LAST_REFRESH_OPENAPI, new Date().toISOString());

        if (openApiResult.downstreamRefreshRan) {
          openApiInvalidationHandled = true;
          forceGlobalParity = deferOpenApiParity;
          if (!deferOpenApiParity) {
            parityRan = true;
            parityGapsCount = openApiResult.parityGapsAdded;
          }
          log.info(
            `OpenAPI: ${openApiResult.endpointsAdded} endpoint updates, ${openApiResult.endpointsRemoved} removed; ` +
            `${openApiResult.implementedByAdded} IMPLEMENTED_BY, ${openApiResult.wrappedByAdded} WRAPPED_BY`
          );
          if (!deferOpenApiParity) {
            log.info(`Parity gaps detected: ${openApiResult.parityGapsAdded}`);
          } else {
            log.info('Parity refresh deferred until repo-derived changelog/widget updates complete.');
          }
        } else {
          const unchangedSuffix = openApiResult.graphChanged ? '' : ' (unchanged endpoint set)';
          log.info(
            `OpenAPI: ${openApiResult.endpointsAdded} endpoint updates, ${openApiResult.endpointsRemoved} removed${unchangedSuffix}`
          );
        }
      } catch (err: unknown) {
        const errMsg = errorMessage(err);
        log.error(`Error refreshing OpenAPI specs`, errMsg);
      }
    }

    // Step 7: Re-run detectEdges for changed files unless OpenAPI already forced
    // a global re-derivation.
    if (changedRepoNames.length > 0 && !openApiInvalidationHandled) {
      log.info('Detecting edges...');
      try {
        const edgeResult = await detectEdges(
          db,
          config.samplesDir,
          changedRepoNames,
          changedFilesByRepoName,
        );
        totalEdgesAdded += edgeResult.implementedByAdded + edgeResult.wrappedByAdded;
        log.info(
          `Edges detected: ${edgeResult.implementedByAdded} IMPLEMENTED_BY, ${edgeResult.wrappedByAdded} WRAPPED_BY`
        );
      } catch (err: unknown) {
        const errMsg = errorMessage(err);
        log.error(`Error detecting edges`, errMsg);
      }
    }

    // Step 8: Re-run parseChangelogs
    log.info('Parsing changelogs...');
    try {
      const changelogResult = await parseChangelogs(db, config.samplesDir, changedRepoNames);
      totalEdgesAdded += changelogResult.edgesAdded;
      log.info(`Changelogs parsed: ${changelogResult.edgesAdded} edges, ${changelogResult.reposProcessed} repos`);
    } catch (err: unknown) {
      const errMsg = errorMessage(err);
      log.error(`Error parsing changelogs`, errMsg);
    }

    // Re-extract deterministic widget API methods when its source docs changed
    for (const [repoDir, changedFiles] of changedFilesByRepo.entries()) {
      const repoName = basename(repoDir);
      try {
        const { runWidgetApiExtractor, shouldRunWidgetApiExtractor } = await import('./extractors/widget-api-methods');
        if (!shouldRunWidgetApiExtractor(repoName, changedFiles)) continue;

        log.info(`Re-extracting widget API methods for ${repoName}...`);
        await runWidgetApiExtractor(db, repoDir, repoName);
      } catch (err: unknown) {
        const errMsg = errorMessage(err);
        log.warn('Widget API re-extraction failed', errMsg);
      }
    }

    // Step 9: Re-run detectParityGaps after all repo-derived sdk/tf producers
    // have been reconciled. When OpenAPI changed endpoint IDs in this sync, the
    // parity pass must be global; otherwise scope it to changed repos only.
    if ((forceGlobalParity || changedRepoNames.length > 0) && !parityRan) {
      log.info('Detecting parity gaps...');
      try {
        const parityResult = await detectParityGaps(
          db,
          forceGlobalParity ? undefined : changedRepoNames,
        );
        parityRan = true;
        parityGapsCount = parityResult.parityGapsAdded;
        log.info(`Parity gaps detected: ${parityResult.parityGapsAdded}`);
      } catch (err: unknown) {
        const errMsg = errorMessage(err);
        log.error(`Error detecting parity gaps`, errMsg);
      }
    }

    // Step 9.5: Incremental Tier 2+3 if semantic mode was previously used
    const indexMode = parseIndexMode(db.getMeta(META.INDEX_MODE));
    if (indexMode === 'semantic_in_progress') {
      log.warn('Previous semantic index was interrupted mid-run', 'run: bun run index --semantic');
    }
    if (indexMode === 'semantic' && (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)) {
      // Re-summarize changed files only
      let totalChangedFiles = 0;
      for (const [, changedFiles] of changedFilesByRepo.entries()) {
        totalChangedFiles += changedFiles.length;
      }

      if (totalChangedFiles > 0) {
        log.info(`Re-summarizing ${totalChangedFiles} changed files...`);
        try {
          const { runSummarizer } = await import('./summarizer');
          // Batch-reset synced flag for changed nodes so they get re-summarized
          const nodeIds: string[] = [];
          for (const [repoDir, changedFiles] of changedFilesByRepo.entries()) {
            const repoName = basename(repoDir);
            for (const filePath of changedFiles) {
              nodeIds.push(`file:${repoName}/${filePath}`);
            }
          }
          db.batchResetSummariesSynced(nodeIds);
          await runSummarizer(db);
        } catch (err: unknown) {
          const errMsg = errorMessage(err);
          log.warn('Re-summarization failed', errMsg);
        }
      }

      // Re-extract README edges if tracked source files changed
      for (const [repoDir, changedFiles] of changedFilesByRepo.entries()) {
        const readmeFiles = changedFiles.filter(f =>
          f === 'README.md' || f === 'CHANGELOG.md' || f === 'MIGRATION.md'
        );
        if (readmeFiles.length > 0) {
          const repoName = basename(repoDir);
          log.info(`Re-extracting README relationships for ${repoName}...`);
          try {
            const { runReadmeExtractor } = await import('./extractors/readme-relationships');
            await runReadmeExtractor(db, repoDir, repoName, config);
          } catch (err: unknown) {
            const errMsg = errorMessage(err);
            log.warn('README re-extraction failed', errMsg);
          }
        }
      }
    }

    // Step 10: Auto-promote/demote tiers based on sync results
    const tierChanges = db.autoPromoteDemote();
    if (tierChanges > 0) log.info(`Tier adjustments: ${tierChanges} repos`);

    // Step 11: Kaizen self-healing
    log.info('Running Kaizen self-healing...');
    let kaizen = { staleUrls: 0, decayed: 0, orphans: 0 };
    try {
      kaizen = await runKaizen(db);
      if (kaizen.staleUrls > 0) log.warn(`${kaizen.staleUrls} stale URLs flagged`);
      if (kaizen.decayed > 0) log.info(`${kaizen.decayed} edges confidence-decayed`);
      if (kaizen.orphans > 0) log.info(`${kaizen.orphans} orphan nodes detected`);
    } catch (err: unknown) {
      const errMsg = errorMessage(err);
      log.error('Error running Kaizen', errMsg);
    }

    // Step 12: Write sync_log entry
    const duration = Date.now() - startTime;
    logger.logSync({
      type: 'incremental',
      repos: repoDirsToSync.length,
      changed: changedRepos.length,
      nodes_added: totalNodesAdded,
      edges_added: totalEdgesAdded,
      parity_gaps: parityGapsCount,
    });
    db.writeSyncLog({
      type: 'incremental',
      duration_ms: duration,
      repos_processed: repoDirsToSync.length,
      nodes_added: totalNodesAdded,
      edges_added: totalEdgesAdded,
      parity_gaps: parityGapsCount,
    });

    // Summary output
    const durationSec = (duration / 1000).toFixed(1);
    const gapsAfter = parityRan ? countParityGaps(db) : gapsBefore;
    const gapsDiff = parityRan ? gapsAfter - gapsBefore : 0;

    const summaryRows: [string, string][] = [
      ['Repos updated:', `${changedRepos.length}`],
      ['Nodes updated:', `${totalNodesAdded}`],
      ['Edges detected:', `${totalEdgesAdded}`],
      ['Duration:', `${durationSec}s`],
    ];
    if (gapsDiff !== 0) {
      const gapIcon = gapsDiff > 0 ? chalk.yellow('⚠') : chalk.green('✓');
      summaryRows.push(['Parity gaps:', `${gapIcon} ${Math.abs(gapsDiff)} ${gapsDiff > 0 ? 'added' : 'resolved'}`]);
    }
    if (kaizen.staleUrls > 0 || kaizen.decayed > 0) {
      summaryRows.push(['Stale edges:', `${kaizen.staleUrls + kaizen.decayed} flagged`]);
    }
    console.error('\n' + summaryBox('Sync Complete', summaryRows));

    // Optimize SQLite query planner after bulk operations
    db.execute('PRAGMA optimize');

    // Write last_index meta
    db.setMeta(META.LAST_INDEX, new Date().toISOString());

    // Restart MCP server so it picks up new code and clears caches
    restartMcpServer();
  } finally {
    // Always release lock
    releaseLock(lockToken);
  }
}

// ============================================================================
// CLI Entry Point
// ============================================================================

if (import.meta.main) {
  runSync().catch((err) => {
    log.error('Sync failed', errorMessage(err));
    process.exit(1);
  });
}
