import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { existsSync, unlinkSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { DB } from '../src/db';
import { META } from '../src/meta';
import { checkAndRefresh } from '../src/freshness-guard';
import { DEFAULT_MODELS } from '../src/config';
import type { OktanautConfig, DataManagerConfig } from '../src/config';

function makeConfig(overrides: Partial<DataManagerConfig> = {}, samplesDir = '/nonexistent'): OktanautConfig {
  return {
    samplesDir,
    dbPath: ':memory:',
    logPath: '/tmp/oktanaut-test.log',
    openApiSpecs: [],
    allowedFetchDomains: ['*.okta.com'],
    models: { ...DEFAULT_MODELS },
    dataManager: {
      refreshThresholds: {
        sdkRepos:  24 * 60 * 60 * 1000,
        openapi:   7  * 24 * 60 * 60 * 1000,
        webCrawl:  7  * 24 * 60 * 60 * 1000,
        summaries: 60 * 60 * 1000,
        ...overrides.refreshThresholds,
      },
      autoRepairOnStartup:      overrides.autoRepairOnStartup ?? true,
      backgroundRefreshEnabled: overrides.backgroundRefreshEnabled ?? true,
      healthLogRetention:       overrides.healthLogRetention ?? 500,
    },
    clientProfile: 'claude',
    outputMode: 'pretty',
    llmBaseUrl: 'https://api.anthropic.com',
    enforcerMode: 'off',
    analyticsEnabled: false,
  };
}

const TEST_HOME = join(tmpdir(), `oktanaut-freshness-home-${process.pid}`);
const TEST_STATE_DIR = join(TEST_HOME, '.oktanaut');
const LOCK_PATH = join(TEST_STATE_DIR, 'sync.lock');
const WAIT_MS = 150;

let savedUserHome: string | undefined;
let savedHomeDir: string | undefined;

beforeEach(() => {
  savedUserHome = process.env.OKTANAUT_USER_HOME;
  savedHomeDir = process.env.OKTANAUT_HOME_DIR;
  process.env.OKTANAUT_USER_HOME = TEST_HOME;
  process.env.OKTANAUT_HOME_DIR = TEST_STATE_DIR;
  mkdirSync(TEST_HOME, { recursive: true });
});

afterEach(() => {
  if (savedUserHome !== undefined) process.env.OKTANAUT_USER_HOME = savedUserHome;
  else delete process.env.OKTANAUT_USER_HOME;
  if (savedHomeDir !== undefined) process.env.OKTANAUT_HOME_DIR = savedHomeDir;
  else delete process.env.OKTANAUT_HOME_DIR;
  try { rmSync(TEST_HOME, { recursive: true, force: true }); } catch {}
});

describe('spawn() — success path', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });
  afterEach(async () => {
    // Wait for any in-flight promises before closing
    await new Promise(r => setTimeout(r, WAIT_MS));
    db.close();
    try {
      unlinkSync(LOCK_PATH);
    } catch {
      /* ignore */
    }
  });

  test('checkAndRefresh spawns openapi worker when LAST_REFRESH_OPENAPI is stale', async () => {
    // Set epoch timestamp (definitely stale) and 1ms threshold
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date(0).toISOString());
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 1, webCrawl: 0, summaries: 0 },
    });

    checkAndRefresh(db, config);
    await new Promise((r) => setTimeout(r, WAIT_MS));

    const meta = db.getMeta(META.LAST_REFRESH_OPENAPI);
    expect(meta).not.toBe(new Date(0).toISOString()); // updated
    expect(new Date(meta!).getTime()).toBeGreaterThan(1000); // not epoch

    const logs = db.getHealthLog(10).filter((l) => l.source === 'openapi');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0].status).toBe('ok');
  });

  test('spawn writes health_log with duration_ms >= 0 on success', async () => {
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date(0).toISOString());
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 1, webCrawl: 0, summaries: 0 },
    });

    checkAndRefresh(db, config);
    await new Promise((r) => setTimeout(r, WAIT_MS));

    const logs = db.getHealthLog(10).filter((l) => l.source === 'openapi');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0].duration_ms).toBeGreaterThanOrEqual(0);
  });
});

describe('spawn() — error path', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, WAIT_MS));
    db.close();
  });

  test('spawn writes health_log with status ok even when worker exits early', async () => {
    // openapi worker calls parseOpenApiSpecs with empty specs array → returns 0 endpoints
    // spawn still marks success because the worker didn't throw
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date(0).toISOString());
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 1, webCrawl: 0, summaries: 0 },
    });

    checkAndRefresh(db, config);
    await new Promise(r => setTimeout(r, WAIT_MS));

    const logs = db.getHealthLog(10).filter(l => l.source === 'openapi');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0].status).toBe('ok');
    expect(logs[0].duration_ms).toBeGreaterThanOrEqual(0);
  });
});

describe('spawn() — dedup', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, WAIT_MS));
    db.close();
  });

  test('two rapid checkAndRefresh calls result in exactly 1 health_log entry for openapi', async () => {
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date(0).toISOString());
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 1, webCrawl: 0, summaries: 0 },
    });

    // First call spawns, second call is deduped
    checkAndRefresh(db, config);
    checkAndRefresh(db, config);

    await new Promise((r) => setTimeout(r, WAIT_MS));

    const logs = db.getHealthLog(10).filter((l) => l.source === 'openapi');
    expect(logs).toHaveLength(1); // exactly one spawn
  });
});

describe('isStale — edge cases', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, WAIT_MS));
    db.close();
  });

  test('malformed date string in meta is treated as stale', async () => {
    db.setMeta(META.LAST_REFRESH_OPENAPI, 'not-a-date');
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 1, webCrawl: 0, summaries: 0 },
    });

    checkAndRefresh(db, config);
    await new Promise((r) => setTimeout(r, WAIT_MS));

    const logs = db.getHealthLog(10).filter((l) => l.source === 'openapi');
    expect(logs.length).toBeGreaterThan(0);
  });

  test('null meta key (no previous refresh) → spawns worker (treated as stale)', async () => {
    // getMeta returns null → !last is true → isStale returns true
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 1, webCrawl: 0, summaries: 0 },
    });
    // LAST_REFRESH_OPENAPI is null (never set)

    checkAndRefresh(db, config);
    await new Promise((r) => setTimeout(r, WAIT_MS));

    const logs = db.getHealthLog(10).filter((l) => l.source === 'openapi');
    expect(logs.length).toBeGreaterThan(0);
  });
});

describe('checkAndRefresh — disabled and guard paths', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, WAIT_MS));
    db.close();
  });

  test('does nothing when backgroundRefreshEnabled is false', async () => {
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date(0).toISOString());
    const config = makeConfig({
      backgroundRefreshEnabled: false,
      refreshThresholds: { sdkRepos: 0, openapi: 1, webCrawl: 0, summaries: 0 },
    });

    checkAndRefresh(db, config);
    await new Promise((r) => setTimeout(r, WAIT_MS));

    const logs = db.getHealthLog(10).filter((l) => l.source === 'openapi');
    expect(logs).toHaveLength(0);
  });

  test('does nothing when REPAIR_IN_PROGRESS is set', async () => {
    db.setMeta(META.REPAIR_IN_PROGRESS, '1');
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date(0).toISOString());
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 1, webCrawl: 0, summaries: 0 },
    });

    checkAndRefresh(db, config);
    await new Promise((r) => setTimeout(r, WAIT_MS));

    const logs = db.getHealthLog(10).filter((l) => l.source === 'openapi');
    expect(logs).toHaveLength(0);
  });

  test('does not spawn when threshold is 0 (disabled)', async () => {
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date(0).toISOString());
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 0 },
    });

    checkAndRefresh(db, config);
    await new Promise((r) => setTimeout(r, WAIT_MS));

    const logs = db.getHealthLog(10);
    expect(logs).toHaveLength(0);
  });

  test('does not spawn when timestamp is fresh (within threshold)', async () => {
    // Set timestamp to now (fresh)
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date().toISOString());
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 24 * 60 * 60 * 1000, webCrawl: 0, summaries: 0 },
    });

    checkAndRefresh(db, config);
    await new Promise((r) => setTimeout(r, WAIT_MS));

    const logs = db.getHealthLog(10).filter((l) => l.source === 'openapi');
    expect(logs).toHaveLength(0);
  });
});

describe('spawn() — multiple source types', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });
  afterEach(async () => {
    await new Promise(r => setTimeout(r, WAIT_MS));
    db.close();
  });

  test('spawns multiple workers for different stale sources', async () => {
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date(0).toISOString());
    db.setMeta(META.LAST_REFRESH_SUMMARIES, new Date(0).toISOString());
    db.setMeta('index_mode', 'structural'); // summaries worker exits early

    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 1, webCrawl: 0, summaries: 1 },
    });

    checkAndRefresh(db, config);
    await new Promise(r => setTimeout(r, WAIT_MS));

    const openapiLogs = db.getHealthLog(10).filter(l => l.source === 'openapi');
    const summaryLogs = db.getHealthLog(10).filter(l => l.source === 'summaries');
    expect(openapiLogs.length).toBeGreaterThan(0);
    expect(summaryLogs.length).toBeGreaterThan(0);
  });

  test('checkAndRefresh with all thresholds at 0 does nothing', async () => {
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 0 },
    });

    checkAndRefresh(db, config);
    await new Promise(r => setTimeout(r, WAIT_MS));

    const logs = db.getHealthLog(10);
    expect(logs).toHaveLength(0);
  });

  test('fresh timestamp prevents spawn even with low threshold', async () => {
    // Set timestamp to NOW (very fresh)
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date().toISOString());
    db.setMeta(META.LAST_REFRESH_SUMMARIES, new Date().toISOString());

    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 1000, webCrawl: 0, summaries: 1000 },
    });

    checkAndRefresh(db, config);
    await new Promise(r => setTimeout(r, WAIT_MS));

    const logs = db.getHealthLog(10);
    expect(logs).toHaveLength(0);
  });
});

describe('refreshSummaries — no-op guards', () => {
  let db: DB;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
    savedEnv['ANTHROPIC_API_KEY'] = process.env.ANTHROPIC_API_KEY;
    savedEnv['OKTANAUT_SAMPLES_DIR'] = process.env.OKTANAUT_SAMPLES_DIR;
  });
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, WAIT_MS));
    db.close();
    // Restore env
    if (savedEnv['ANTHROPIC_API_KEY'] === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedEnv['ANTHROPIC_API_KEY'];
    if (savedEnv['OKTANAUT_SAMPLES_DIR'] === undefined) delete process.env.OKTANAUT_SAMPLES_DIR;
    else process.env.OKTANAUT_SAMPLES_DIR = savedEnv['OKTANAUT_SAMPLES_DIR'];
  });

  test('refreshSummaries exits cleanly when INDEX_MODE is structural — health_log ok', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    db.setMeta('index_mode', 'structural'); // not 'semantic'
    db.setMeta(META.LAST_REFRESH_SUMMARIES, new Date(0).toISOString());

    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 1 },
    });

    checkAndRefresh(db, config);
    await new Promise((r) => setTimeout(r, WAIT_MS));

    // Worker ran but exited early — spawn still marks it 'ok' and writes meta key
    const logs = db.getHealthLog(10).filter((l) => l.source === 'summaries');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0].status).toBe('ok');
    // Meta key is written by spawn on success
    expect(db.getMeta(META.LAST_REFRESH_SUMMARIES)).not.toBe(new Date(0).toISOString());
  });

  test('refreshSummaries exits cleanly when ANTHROPIC_API_KEY is absent — health_log ok', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    db.setMeta('index_mode', 'semantic');
    db.setMeta(META.LAST_REFRESH_SUMMARIES, new Date(0).toISOString());

    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 1 },
    });

    checkAndRefresh(db, config);
    await new Promise((r) => setTimeout(r, WAIT_MS));

    // Worker exits early (no API key) — spawn still writes ok
    const logs = db.getHealthLog(10).filter((l) => l.source === 'summaries');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0].status).toBe('ok');
  });
});
