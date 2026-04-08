import { DB } from './db';
import type { OktanautConfig } from './config';
import { errorMessage } from './config';
import { META } from './meta';
import { log } from './log';

// ============================================================================
// RefreshManager — module-level singleton
// ============================================================================

const inProgress = new Map<string, { promise: Promise<void>; startedAt: number }>();
const MAX_WORKER_MS = 10 * 60 * 1000; // 10 minutes — auto-clear stale workers

export interface RefreshBackgroundTask {
  name: string;
  promise: Promise<void>;
  startedAt: number;
}

function isStale(db: DB, metaKey: string, thresholdMs: number): boolean {
  const last = db.getMeta(metaKey);
  if (!last) return true;

  const lastTime = new Date(last).getTime();
  if (Number.isNaN(lastTime)) return true;

  return (Date.now() - lastTime) > thresholdMs;
}

function spawn(
  source: string,
  worker: () => Promise<void>,
  db: DB,
  config: OktanautConfig
): void {
  const existing = inProgress.get(source);
  if (existing) {
    // Skip if worker is still running (elapsed < max threshold)
    if (Date.now() - existing.startedAt < MAX_WORKER_MS) return;
    // Worker timed out — delete and allow retry
    inProgress.delete(source);
  }

  const start = Date.now();
  const metaKey = `last_refresh_${source}`;

  const p = worker()
    .then(() => {
      db.setMeta(metaKey, new Date().toISOString());
      db.writeHealthLog(
        { source, status: 'ok', durationMs: Date.now() - start },
        config.dataManager.healthLogRetention
      );
      // Clear last error if it was from this source
      try {
        const lastError = db.getMeta(META.LAST_REFRESH_ERROR);
        if (lastError) {
          const e = JSON.parse(lastError) as { source: string };
          if (e.source === source) db.deleteMeta(META.LAST_REFRESH_ERROR);
        }
      } catch { /* ignore — best-effort cleanup */ }
    })
    .catch((err: unknown) => {
      const message = errorMessage(err);
      db.setMeta(META.LAST_REFRESH_ERROR, JSON.stringify({
        source,
        message,
        at: new Date().toISOString(),
      }));
      db.writeHealthLog(
        { source, status: 'error', durationMs: Date.now() - start, error: message },
        config.dataManager.healthLogRetention
      );
    })
    .finally(() => inProgress.delete(source));

  inProgress.set(source, { promise: p, startedAt: Date.now() });
}

export function listInProgressRefreshTasks(): RefreshBackgroundTask[] {
  return Array.from(inProgress.entries(), ([source, task]) => ({
    name: source,
    promise: task.promise,
    startedAt: task.startedAt,
  }));
}

// ============================================================================
// Worker implementations
// ============================================================================

async function refreshSdkRepos(config: OktanautConfig): Promise<void> {
  const { runSync } = await import('./sync');
  await runSync({ skipPrompt: true });
}

async function refreshOpenApi(db: DB, config: OktanautConfig): Promise<void> {
  const { refreshOpenApiGraph } = await import('./openapi-refresh');
  await refreshOpenApiGraph(db, config.samplesDir, config.openApiSpecs);
}

async function refreshWebCrawl(): Promise<void> {
  const { runCrawl } = await import('./crawler');
  await runCrawl();
}

async function refreshSummaries(db: DB): Promise<void> {
  const { parseIndexMode } = await import('./meta');
  if (parseIndexMode(db.getMeta(META.INDEX_MODE)) !== 'semantic') return;
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) return;

  const unsummarised = db.getUnsummarisedNodes();
  if (unsummarised.length === 0) return;

  const { runSummarizer } = await import('./summarizer');
  await runSummarizer(db);
}

// ============================================================================
// Main entry point — called before every tool dispatch
// ============================================================================

/**
 * Fire-and-forget freshness check. Never awaits. Never throws.
 * Each source is checked independently; stale sources are refreshed in the background.
 */
export function checkAndRefresh(db: DB, config: OktanautConfig): void {
  try {
    if (!config.dataManager.backgroundRefreshEnabled) return;

    // Don't spawn refreshes while startup repair is running
    if (db.getMeta(META.REPAIR_IN_PROGRESS) === '1') return;

    const { sdkRepos, openapi, webCrawl, summaries } = config.dataManager.refreshThresholds;

    // Check inProgress BEFORE isStale to avoid a DB read when a refresh is already running
    if (sdkRepos > 0 && !inProgress.has('sdk_repos') && isStale(db, META.LAST_REFRESH_SDK_REPOS, sdkRepos)) {
      spawn('sdk_repos', () => refreshSdkRepos(config), db, config);
    }

    if (openapi > 0 && !inProgress.has('openapi') && isStale(db, META.LAST_REFRESH_OPENAPI, openapi)) {
      spawn('openapi', () => refreshOpenApi(db, config), db, config);
    }

    if (webCrawl > 0 && !inProgress.has('web_crawl') && isStale(db, META.LAST_REFRESH_WEB_CRAWL, webCrawl)) {
      spawn('web_crawl', () => refreshWebCrawl(), db, config);
    }

    if (summaries > 0 && !inProgress.has('summaries') && isStale(db, META.LAST_REFRESH_SUMMARIES, summaries)) {
      spawn('summaries', () => refreshSummaries(db), db, config);
    }
  } catch (err: unknown) {
    // Never throw — this is fire-and-forget, but log for debugging
    log.warn('Background freshness check error', errorMessage(err));
  }
}
