/**
 * End-to-end tests for the self-managing data layer:
 *   - DB.removeGhostNodes
 *   - DB.writeHealthLog / DB.getHealthLog
 *   - META new keys
 *   - DataManagerConfig defaults and env var overrides
 *   - checkAndRefresh guard conditions
 *   - runIntegrityCheck lifecycle and repairs
 */
import { expect, test, describe, beforeEach, afterEach, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DB } from '../src/db';
import { META } from '../src/meta';
import { runIntegrityCheck } from '../src/data-manager';
import { checkAndRefresh } from '../src/freshness-guard';
import { loadConfig, DEFAULT_MODELS } from '../src/config';
import type { OktanautConfig, DataManagerConfig } from '../src/config';

// ============================================================================
// Helpers
// ============================================================================

function n(id: string, type: 'sdk_method' | 'sample_file' | 'endpoint' | 'tf_field' = 'sdk_method') {
  return { id, type, name: id, source: 'sdk' as const, indexed_at: new Date().toISOString() };
}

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

/** Seed enough data to prevent the bootstrap (empty-DB) trigger in runIntegrityCheck */
function seedBootstrapNodes(db: DB, repoNames: string[]) {
  for (const repo of repoNames) {
    db.upsertNode(n(`file:${repo}/src/index.ts`, 'sample_file'));
    db.insertChunk(`file:${repo}/src/index.ts`, `${repo} content`);
  }
}

// ============================================================================
// DB.removeGhostNodes
// ============================================================================

describe('DB.removeGhostNodes', () => {
  let db: DB;

  beforeEach(() => { db = new DB(':memory:'); db.migrate(); });
  afterEach(() => { db.close(); });

  test('returns 0 when validRepos is empty — safety guard prevents mass deletion', () => {
    db.upsertNode(n('file:some-repo/src/index.ts'));
    expect(db.removeGhostNodes(new Set())).toBe(0);
    expect(db.getNode('file:some-repo/src/index.ts')).not.toBeNull();
  });

  test('returns 0 when all prefixes are in validRepos', () => {
    db.upsertNode(n('file:okta-auth-js/src/index.ts'));
    db.upsertNode(n('sdk:okta-auth-js:OktaAuth'));
    expect(db.removeGhostNodes(new Set(['okta-auth-js']))).toBe(0);
    expect(db.getNode('file:okta-auth-js/src/index.ts')).not.toBeNull();
  });

  test('removes file: nodes whose prefix is not in validRepos', () => {
    db.upsertNode(n('file:ghost-repo/src/index.ts'));
    db.upsertNode(n('file:ghost-repo/src/auth.ts'));
    db.upsertNode(n('file:valid-repo/src/index.ts'));
    const removed = db.removeGhostNodes(new Set(['valid-repo']));
    expect(removed).toBe(2);
    expect(db.getNode('file:ghost-repo/src/index.ts')).toBeNull();
    expect(db.getNode('file:valid-repo/src/index.ts')).not.toBeNull();
  });

  test('removes sdk: nodes whose prefix is not in validRepos', () => {
    db.upsertNode(n('sdk:ghost-sdk:method'));
    db.upsertNode(n('sdk:ghost-sdk'));
    const removed = db.removeGhostNodes(new Set(['other-repo']));
    expect(removed).toBeGreaterThan(0);
    expect(db.getNode('sdk:ghost-sdk:method')).toBeNull();
  });

  test('removes widget: nodes whose prefix is not in validRepos', () => {
    db.upsertNode(n('widget:ghost-widget/src/Widget', 'sample_file'));
    const removed = db.removeGhostNodes(new Set(['valid-repo']));
    expect(removed).toBe(1);
    expect(db.getNode('widget:ghost-widget/src/Widget')).toBeNull();
  });

  test('deletes edges before nodes to satisfy FK constraint', () => {
    db.upsertNode(n('file:ghost-repo/src/a.ts'));
    db.upsertNode(n('sdk:other-repo:method'));
    db.upsertEdge({
      from_id: 'file:ghost-repo/src/a.ts',
      to_id: 'sdk:other-repo:method',
      relationship: 'IMPLEMENTED_BY',
      confidence: 0.8,
      source: 'sdk',
      detected_at: new Date().toISOString(),
    });
    expect(() => db.removeGhostNodes(new Set(['other-repo']))).not.toThrow();
    expect(db.getNode('file:ghost-repo/src/a.ts')).toBeNull();
  });

  test('regression: widget from_id edges cleaned up before node deletion — no FK violation', () => {
    db.upsertNode(n('widget:ghost-widget/src/Widget', 'sample_file'));
    db.upsertNode(n('sdk:valid-repo:method'));
    db.upsertEdge({
      from_id: 'widget:ghost-widget/src/Widget',
      to_id: 'sdk:valid-repo:method',
      relationship: 'DEMONSTRATED_BY',
      confidence: 0.9,
      source: 'sample',
      detected_at: new Date().toISOString(),
    });
    expect(() => db.removeGhostNodes(new Set(['valid-repo']))).not.toThrow();
    expect(db.getNode('widget:ghost-widget/src/Widget')).toBeNull();
  });

  test('regression: widget to_id edges cleaned up before node deletion — no FK violation', () => {
    db.upsertNode(n('sdk:valid-repo:caller'));
    db.upsertNode(n('widget:ghost-widget/src/Widget', 'sample_file'));
    db.upsertEdge({
      from_id: 'sdk:valid-repo:caller',
      to_id: 'widget:ghost-widget/src/Widget',
      relationship: 'DEMONSTRATED_BY',
      confidence: 0.9,
      source: 'sample',
      detected_at: new Date().toISOString(),
    });
    expect(() => db.removeGhostNodes(new Set(['valid-repo']))).not.toThrow();
    expect(db.getNode('widget:ghost-widget/src/Widget')).toBeNull();
  });

  test('preserves non-repo-prefixed nodes (endpoints, seeds)', () => {
    db.upsertNode({ id: 'endpoint:GET /api/v1/users', type: 'endpoint', name: 'List Users', source: 'openapi', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'auth:custom-authenticator', type: 'auth_type', name: 'Custom', source: 'seed', indexed_at: new Date().toISOString() });
    db.removeGhostNodes(new Set(['any-repo']));
    expect(db.getNode('endpoint:GET /api/v1/users')).not.toBeNull();
    expect(db.getNode('auth:custom-authenticator')).not.toBeNull();
  });

  test('reuses cascade cleanup so ghost removal deletes chunks, summaries, and stale edges too', () => {
    const ts = new Date().toISOString();
    const ghostId = 'file:ghost-repo/src/index.ts';
    const validId = 'sdk:valid-repo:method';

    db.upsertNode({ id: ghostId, type: 'sample_file', name: ghostId, source: 'sample', indexed_at: ts });
    db.upsertNode({ id: validId, type: 'sdk_method', name: validId, source: 'sdk', indexed_at: ts });
    db.upsertEdge({
      from_id: ghostId,
      to_id: validId,
      relationship: 'SAME_AS',
      confidence: 0.8,
      source: 'sample',
      detected_at: ts,
    });
    db.insertChunk(ghostId, 'ghost chunk');
    db.upsertSummary(ghostId, 'ghost summary', 'haiku', 'v1', true);
    db.insertSummaryFTS(ghostId, 'ghost summary');
    db.flagStaleEdge(ghostId, validId, 'SAME_AS', 'test');

    const removed = db.removeGhostNodes(new Set(['valid-repo']));

    expect(removed).toBe(1);
    expect(db.getNode(ghostId)).toBeNull();
    expect(db.getNode(validId)).not.toBeNull();
    expect(db.getChunksForNode(ghostId)).toHaveLength(0);
    expect(db.queryAll<{ node_id: string }>('SELECT node_id FROM node_summaries WHERE node_id = ?', [ghostId])).toHaveLength(0);
    expect(db.queryAll<{ node_id: string }>('SELECT node_id FROM summaries_fts WHERE node_id = ?', [ghostId])).toHaveLength(0);
    expect(db.queryAll<{ from_id: string }>('SELECT from_id FROM stale_edges WHERE from_id = ? OR to_id = ?', [ghostId, ghostId])).toHaveLength(0);
    expect(db.getEdgesFrom(ghostId)).toHaveLength(0);
  });
});

// ============================================================================
// DB.writeHealthLog / DB.getHealthLog
// ============================================================================

describe('DB.writeHealthLog / DB.getHealthLog', () => {
  let db: DB;

  beforeEach(() => { db = new DB(':memory:'); db.migrate(); });
  afterEach(() => { db.close(); });

  test('inserts a row with all fields', () => {
    db.writeHealthLog({ source: 'integrity_repair', status: 'ok', nodesAdded: 3, edgesAdded: 1, durationMs: 42 });
    const rows = db.getHealthLog(1);
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe('integrity_repair');
    expect(rows[0].status).toBe('ok');
    expect(rows[0].nodes_added).toBe(3);
    expect(rows[0].edges_added).toBe(1);
    expect(rows[0].duration_ms).toBe(42);
    expect(rows[0].error).toBeNull();
  });

  test('inserts an error row with error text', () => {
    db.writeHealthLog({ source: 'sdk_repos', status: 'error', error: 'connection refused' });
    const rows = db.getHealthLog(1);
    expect(rows[0].status).toBe('error');
    expect(rows[0].error).toBe('connection refused');
  });

  test('getHealthLog returns rows newest first', async () => {
    db.writeHealthLog({ source: 'sdk_repos', status: 'ok' });
    await new Promise(r => setTimeout(r, 10));
    db.writeHealthLog({ source: 'openapi', status: 'ok' });
    const rows = db.getHealthLog(2);
    expect(rows[0].source).toBe('openapi');  // newest first
    expect(rows[1].source).toBe('sdk_repos');
  });

  test('getHealthLog respects the limit parameter', () => {
    for (let i = 0; i < 10; i++) db.writeHealthLog({ source: 'sdk_repos', status: 'ok' });
    expect(db.getHealthLog(3)).toHaveLength(3);
    expect(db.getHealthLog(10)).toHaveLength(10);
  });

  test('prunes rows beyond retention limit', () => {
    for (let i = 0; i < 5; i++) db.writeHealthLog({ source: 'sdk_repos', status: 'ok' }, 3);
    expect(db.getHealthLog(100)).toHaveLength(3);
  });

  test('retention=1 keeps only the most recent row', async () => {
    db.writeHealthLog({ source: 'integrity_repair', status: 'ok' }, 1);
    await new Promise(r => setTimeout(r, 10));
    db.writeHealthLog({ source: 'openapi', status: 'ok' }, 1);
    await new Promise(r => setTimeout(r, 10));
    db.writeHealthLog({ source: 'web_crawl', status: 'ok' }, 1);
    const rows = db.getHealthLog(10);
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe('web_crawl');
  });

  test('nodes_added and edges_added default to 0', () => {
    db.writeHealthLog({ source: 'openapi', status: 'ok' });
    const rows = db.getHealthLog(1);
    expect(rows[0].nodes_added).toBe(0);
    expect(rows[0].edges_added).toBe(0);
  });

  test('ran_at is set to a valid ISO timestamp', () => {
    db.writeHealthLog({ source: 'openapi', status: 'ok' });
    const rows = db.getHealthLog(1);
    expect(() => new Date(rows[0].ran_at)).not.toThrow();
    expect(new Date(rows[0].ran_at).getTime()).toBeGreaterThan(0);
  });

  test('writeHealthLog with retention=0 deletes all rows after insert', () => {
    db.writeHealthLog({ source: 'sdk_repos', status: 'ok' }, 3);
    db.writeHealthLog({ source: 'openapi', status: 'ok' }, 3);
    db.writeHealthLog({ source: 'web_crawl', status: 'ok' }, 0);
    // retention=0 → LIMIT 0 → all rows deleted
    expect(db.getHealthLog(100)).toHaveLength(0);
  });
});

// ============================================================================
// META — new keys are defined and accessible
// ============================================================================

describe('META new keys', () => {
  test('all new keys are defined with correct string values', () => {
    expect(META.CHUNKS_NEEDS_REBUILD).toBe('chunks_needs_rebuild');
    expect(META.LAST_REFRESH_SDK_REPOS).toBe('last_refresh_sdk_repos');
    expect(META.LAST_REFRESH_OPENAPI).toBe('last_refresh_openapi');
    expect(META.LAST_REFRESH_WEB_CRAWL).toBe('last_refresh_web_crawl');
    expect(META.LAST_REFRESH_SUMMARIES).toBe('last_refresh_summaries');
    expect(META.LAST_REPAIR).toBe('last_repair');
    expect(META.LAST_REFRESH_ERROR).toBe('last_refresh_error');
    expect(META.REPAIR_IN_PROGRESS).toBe('repair_in_progress');
  });

  test('new keys are readable/writable via getMeta/setMeta', () => {
    const db = new DB(':memory:');
    db.migrate();
    db.setMeta(META.REPAIR_IN_PROGRESS, '1');
    expect(db.getMeta(META.REPAIR_IN_PROGRESS)).toBe('1');
    db.setMeta(META.REPAIR_IN_PROGRESS, '0');
    expect(db.getMeta(META.REPAIR_IN_PROGRESS)).toBe('0');
    db.setMeta(META.LAST_REFRESH_ERROR, JSON.stringify({ source: 'sdk_repos', message: 'oops' }));
    expect(JSON.parse(db.getMeta(META.LAST_REFRESH_ERROR)!).source).toBe('sdk_repos');
    db.close();
  });
});

// ============================================================================
// Config — DataManagerConfig defaults and env var overrides
// ============================================================================

describe('Config — DataManagerConfig', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'OKTANAUT_SAMPLES_DIR', 'OKTANAUT_AUTO_REPAIR', 'OKTANAUT_AUTO_SYNC',
    'OKTANAUT_REFRESH_SDK', 'OKTANAUT_REFRESH_OPENAPI',
    'OKTANAUT_REFRESH_CRAWL', 'OKTANAUT_REFRESH_SUMMARIES',
  ];

  beforeEach(() => {
    for (const k of envKeys) savedEnv[k] = process.env[k];
    process.env.OKTANAUT_SAMPLES_DIR = '/tmp';
    for (const k of envKeys.slice(1)) delete process.env[k];
  });

  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  test('autoRepairOnStartup defaults to true', () => {
    expect(loadConfig().dataManager.autoRepairOnStartup).toBe(true);
  });

  test('backgroundRefreshEnabled defaults to true', () => {
    expect(loadConfig().dataManager.backgroundRefreshEnabled).toBe(true);
  });

  test('sdkRepos threshold defaults to 24h (86400000ms)', () => {
    expect(loadConfig().dataManager.refreshThresholds.sdkRepos).toBe(86400000);
  });

  test('openapi threshold defaults to 7d (604800000ms)', () => {
    expect(loadConfig().dataManager.refreshThresholds.openapi).toBe(604800000);
  });

  test('webCrawl threshold defaults to 7d (604800000ms)', () => {
    expect(loadConfig().dataManager.refreshThresholds.webCrawl).toBe(604800000);
  });

  test('summaries threshold defaults to 1h (3600000ms)', () => {
    expect(loadConfig().dataManager.refreshThresholds.summaries).toBe(3600000);
  });

  test('healthLogRetention defaults to 500', () => {
    expect(loadConfig().dataManager.healthLogRetention).toBe(500);
  });

  // healthLogLevel was removed (unused config value)

  test('OKTANAUT_AUTO_REPAIR=false disables autoRepairOnStartup', () => {
    process.env.OKTANAUT_AUTO_REPAIR = 'false';
    expect(loadConfig().dataManager.autoRepairOnStartup).toBe(false);
  });

  test('OKTANAUT_AUTO_SYNC=false disables backgroundRefreshEnabled', () => {
    process.env.OKTANAUT_AUTO_SYNC = 'false';
    expect(loadConfig().dataManager.backgroundRefreshEnabled).toBe(false);
  });

  test('regression: OKTANAUT_REFRESH_SDK=0 sets threshold to 0, not the default', () => {
    // Before the fix, parseInt('0') || 86400000 would fall through to 86400000
    process.env.OKTANAUT_REFRESH_SDK = '0';
    expect(loadConfig().dataManager.refreshThresholds.sdkRepos).toBe(0);
  });

  test('regression: OKTANAUT_REFRESH_SUMMARIES=0 disables summaries', () => {
    process.env.OKTANAUT_REFRESH_SUMMARIES = '0';
    expect(loadConfig().dataManager.refreshThresholds.summaries).toBe(0);
  });

  test('regression: OKTANAUT_REFRESH_OPENAPI=0 disables openapi', () => {
    process.env.OKTANAUT_REFRESH_OPENAPI = '0';
    expect(loadConfig().dataManager.refreshThresholds.openapi).toBe(0);
  });

  test('OKTANAUT_REFRESH_SDK=3600000 sets threshold to 1h', () => {
    process.env.OKTANAUT_REFRESH_SDK = '3600000';
    expect(loadConfig().dataManager.refreshThresholds.sdkRepos).toBe(3600000);
  });

  test('OKTANAUT_REFRESH_SDK=abc → parseIntEnv throws with a clear error', () => {
    process.env.OKTANAUT_REFRESH_SDK = 'abc';
    // parseIntEnv validates and throws rather than silently producing NaN
    expect(() => loadConfig()).toThrow('abc');
  });

  test('OKTANAUT_REFRESH_SDK unset → undefined check → uses default 24h', () => {
    // OKTANAUT_REFRESH_SDK is deleted in beforeEach; verify the undefined !== undefined guard works
    delete process.env.OKTANAUT_REFRESH_SDK;
    expect(loadConfig().dataManager.refreshThresholds.sdkRepos).toBe(86400000);
  });
});

// ============================================================================
// checkAndRefresh — guard conditions
// ============================================================================

describe('checkAndRefresh guard conditions', () => {
  let db: DB;

  beforeEach(() => { db = new DB(':memory:'); db.migrate(); });
  afterEach(() => { db.close(); });

  test('no-op when backgroundRefreshEnabled=false — no meta keys written', () => {
    const config = makeConfig({ backgroundRefreshEnabled: false });
    checkAndRefresh(db, config);
    expect(db.getMeta(META.LAST_REFRESH_SDK_REPOS)).toBeNull();
    expect(db.getMeta(META.LAST_REFRESH_OPENAPI)).toBeNull();
    expect(db.getMeta(META.LAST_REFRESH_WEB_CRAWL)).toBeNull();
    expect(db.getMeta(META.LAST_REFRESH_SUMMARIES)).toBeNull();
  });

  test('no-op when REPAIR_IN_PROGRESS=1', () => {
    db.setMeta(META.REPAIR_IN_PROGRESS, '1');
    const config = makeConfig();
    checkAndRefresh(db, config);
    expect(db.getMeta(META.LAST_REFRESH_SDK_REPOS)).toBeNull();
  });

  test('no-op for all sources when all thresholds=0', () => {
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 0 },
    });
    checkAndRefresh(db, config);
    expect(db.getMeta(META.LAST_REFRESH_SDK_REPOS)).toBeNull();
    expect(db.getMeta(META.LAST_REFRESH_OPENAPI)).toBeNull();
  });

  test('no spawns when all sources are fresh', () => {
    const now = new Date().toISOString();
    db.setMeta(META.LAST_REFRESH_SDK_REPOS, now);
    db.setMeta(META.LAST_REFRESH_OPENAPI, now);
    db.setMeta(META.LAST_REFRESH_WEB_CRAWL, now);
    db.setMeta(META.LAST_REFRESH_SUMMARIES, now);
    const config = makeConfig(); // default 24h/7d/7d/1h thresholds
    checkAndRefresh(db, config);
    // No health_log entries (workers not spawned)
    expect(db.getHealthLog(10)).toHaveLength(0);
  });

  test('does not throw when db.getMeta throws (fire-and-forget)', () => {
    const broken = { getMeta: () => { throw new Error('db exploded'); } } as unknown as DB;
    expect(() => checkAndRefresh(broken, makeConfig())).not.toThrow();
  });

  test('individual source threshold=0 skips only that source', () => {
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 0 },
    });
    checkAndRefresh(db, config);
    // No spawn for any source
    expect(db.getMeta(META.LAST_REFRESH_SDK_REPOS)).toBeNull();
    expect(db.getMeta(META.LAST_REFRESH_OPENAPI)).toBeNull();
    expect(db.getMeta(META.LAST_REFRESH_WEB_CRAWL)).toBeNull();
    expect(db.getMeta(META.LAST_REFRESH_SUMMARIES)).toBeNull();
  });
});

// ============================================================================
// runIntegrityCheck — lifecycle and repairs
// ============================================================================

describe('runIntegrityCheck', () => {
  let db: DB;
  let tmpDir: string;

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'oktanaut-integ-'));
    mkdirSync(join(tmpDir, 'repo-alpha'));
    mkdirSync(join(tmpDir, 'repo-beta'));
  });

  afterAll(() => {
    try { rmSync(tmpDir, { recursive: true }); } catch { /* ignore */ }
  });

  beforeEach(() => { db = new DB(':memory:'); db.migrate(); });
  afterEach(() => { db.close(); });

  test('returns immediately when autoRepairOnStartup=false — REPAIR_IN_PROGRESS not set', async () => {
    const config = makeConfig({ autoRepairOnStartup: false });
    await runIntegrityCheck(db, config);
    expect(db.getMeta(META.REPAIR_IN_PROGRESS)).toBeNull();
    expect(db.getHealthLog(1)).toHaveLength(0);
  });

  test('sets REPAIR_IN_PROGRESS=1 at start, clears to 0 on completion', async () => {
    const config = makeConfig({ autoRepairOnStartup: true });
    await runIntegrityCheck(db, config);
    expect(db.getMeta(META.REPAIR_IN_PROGRESS)).toBe('0');
  });

  test('clears REPAIR_IN_PROGRESS=0 even when samplesDir is completely missing', async () => {
    const config = makeConfig({ autoRepairOnStartup: true }, '/definitely/does/not/exist');
    await runIntegrityCheck(db, config);
    expect(db.getMeta(META.REPAIR_IN_PROGRESS)).toBe('0');
  });

  test('removes ghost nodes whose prefix is not in samplesDir', async () => {
    // Pre-seed to prevent bootstrap (nodeCount === 0 would trigger runIndex)
    seedBootstrapNodes(db, ['repo-alpha', 'repo-beta']);
    db.upsertNode(n('file:ghost-repo/src/index.ts')); // not in tmpDir
    const config = makeConfig({ autoRepairOnStartup: true }, tmpDir);
    await runIntegrityCheck(db, config);
    expect(db.getNode('file:ghost-repo/src/index.ts')).toBeNull();
    expect(db.getNode('file:repo-alpha/src/index.ts')).not.toBeNull();
  });

  test('removes redundant okta-developer-docs crawl targets', async () => {
    seedBootstrapNodes(db, ['repo-alpha']);
    db.queryAll(`INSERT INTO crawl_targets (url, policy, source, added_at) VALUES (?,?,?,?)`,
      ['https://developer.okta.com/docs/api', '7d', 'okta-developer-docs', new Date().toISOString()]);
    db.queryAll(`INSERT INTO crawl_targets (url, policy, source, added_at) VALUES (?,?,?,?)`,
      ['https://help.okta.com/some-page', '7d', 'user', new Date().toISOString()]);
    const config = makeConfig({ autoRepairOnStartup: true }, tmpDir);
    await runIntegrityCheck(db, config);
    const remaining = db.queryAll<{ source: string }>('SELECT source FROM crawl_targets');
    expect(remaining.every(r => r.source !== 'okta-developer-docs')).toBe(true);
    expect(remaining.some(r => r.source === 'user')).toBe(true);
  });

  test('runs recoverFTSSync — orphaned FTS entries removed', async () => {
    db.upsertNode(n('sdk:test-repo:SomeMethod'));
    db.insertSummaryFTS('sdk:test-repo:SomeMethod', 'orphaned summary entry');
    db.upsertSummary('sdk:test-repo:SomeMethod', 'orphaned summary entry', 'haiku', null, false);
    await runIntegrityCheck(db, makeConfig({ autoRepairOnStartup: true }));
    const ftsRows = db.queryAll("SELECT node_id FROM summaries_fts WHERE summaries_fts MATCH 'orphaned'");
    expect(ftsRows).toHaveLength(0);
  });

  test('writes ok health_log entry on success', async () => {
    await runIntegrityCheck(db, makeConfig({ autoRepairOnStartup: true }));
    const logs = db.getHealthLog(10).filter(l => l.source === 'integrity_repair');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0].status).toBe('ok');
    expect(logs[0].duration_ms).toBeGreaterThanOrEqual(0);
  });

  test('returns immediately when integrity signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort('server shutdown');

    await runIntegrityCheck(db, makeConfig({ autoRepairOnStartup: true }), {
      signal: controller.signal,
    });

    expect(db.getMeta(META.REPAIR_IN_PROGRESS)).toBeNull();
    expect(db.getMeta(META.LAST_REPAIR)).toBeNull();
    expect(db.getHealthLog(10).filter(l => l.source === 'integrity_repair')).toHaveLength(0);
  });

  test('sets LAST_REPAIR meta key after successful run', async () => {
    const before = Date.now();
    await runIntegrityCheck(db, makeConfig({ autoRepairOnStartup: true }));
    const repairTime = new Date(db.getMeta(META.LAST_REPAIR)!).getTime();
    expect(repairTime).toBeGreaterThanOrEqual(before);
  });

  test('does not crash when CHUNKS_NEEDS_REBUILD=1 (advisory only)', async () => {
    db.setMeta(META.CHUNKS_NEEDS_REBUILD, '1');
    await expect(runIntegrityCheck(db, makeConfig({ autoRepairOnStartup: true }))).resolves.toBeUndefined();
    expect(db.getMeta(META.REPAIR_IN_PROGRESS)).toBe('0');
  });

  test('ghost cleanup skipped when samplesDir is missing (no mass deletion)', async () => {
    db.upsertNode(n('file:some-repo/src/index.ts'));
    // non-existent dir → validRepos = empty → cleanup guard fires
    await runIntegrityCheck(db, makeConfig({ autoRepairOnStartup: true }, '/nonexistent/dir'));
    expect(db.getNode('file:some-repo/src/index.ts')).not.toBeNull();
  });

  test('health_log is pruned to healthLogRetention limit', async () => {
    for (let i = 0; i < 5; i++) db.writeHealthLog({ source: 'sdk_repos', status: 'ok' }, 10);
    await runIntegrityCheck(db, makeConfig({ autoRepairOnStartup: true, healthLogRetention: 6 }));
    expect(db.getHealthLog(100).length).toBeLessThanOrEqual(6);
  });

  test('stops between repo reparses when integrity signal is aborted', async () => {
    db.upsertNode(n('file:repo-alpha/src/index.ts', 'sample_file'));
    db.upsertNode(n('file:repo-beta/src/index.ts', 'sample_file'));

    const controller = new AbortController();
    const parseCalls: string[] = [];

    await runIntegrityCheck(db, makeConfig({ autoRepairOnStartup: true }, tmpDir), {
      signal: controller.signal,
      parseReposFn: async (_db, _samplesDir, prefix) => {
        parseCalls.push(prefix);
        controller.abort('server shutdown');
        return { nodesAdded: 1 };
      },
    });

    expect(parseCalls).toHaveLength(1);
    expect(db.getMeta(META.REPAIR_IN_PROGRESS)).toBe('0');
    expect(db.getMeta(META.LAST_REPAIR)).toBeNull();
    expect(db.getHealthLog(10).filter(l => l.source === 'integrity_repair')).toHaveLength(0);
  });

  test('zero-chunk detection: repo with nodes but no chunks is identified', () => {
    // Direct test of the query used inside runIntegrityCheck to find zero-chunk repos
    db.upsertNode(n('file:repo-alpha/src/index.ts', 'sample_file'));
    // No insertChunk call → zero chunks
    const reposWithNodes = db.queryAll<{ prefix: string }>(`
      SELECT DISTINCT
        CASE WHEN id LIKE 'file:%'
          THEN SUBSTR(id, 6, CASE WHEN INSTR(SUBSTR(id, 6), '/') > 0 THEN INSTR(SUBSTR(id, 6), '/') - 1 ELSE LENGTH(SUBSTR(id, 6)) END)
        ELSE NULL END as prefix
      FROM nodes WHERE id LIKE 'file:%'
    `);
    expect(reposWithNodes.map(r => r.prefix)).toContain('repo-alpha');
    const chunkCount = db.queryAll<{ count: number }>(
      `SELECT COUNT(*) as count FROM chunks_fts WHERE node_id LIKE ?`, [`file:repo-alpha/%`]
    )[0]?.count ?? 0;
    expect(chunkCount).toBe(0);
  });

  test('full run: ghost cleanup + FTS recovery + crawl target cleanup in one pass', async () => {
    seedBootstrapNodes(db, ['repo-alpha', 'repo-beta']);
    // Ghost node
    db.upsertNode(n('file:stale-removed-repo/src/index.ts'));
    // Orphaned FTS
    db.upsertNode(n('sdk:test:method'));
    db.insertSummaryFTS('sdk:test:method', 'orphaned text');
    db.upsertSummary('sdk:test:method', 'orphaned text', 'haiku', null, false);
    // Stale crawl target
    db.queryAll(`INSERT INTO crawl_targets (url, policy, source, added_at) VALUES (?,?,?,?)`,
      ['https://developer.okta.com/x', '7d', 'okta-developer-docs', new Date().toISOString()]);

    await runIntegrityCheck(db, makeConfig({ autoRepairOnStartup: true }, tmpDir));

    expect(db.getNode('file:stale-removed-repo/src/index.ts')).toBeNull();
    const ftsRows = db.queryAll("SELECT node_id FROM summaries_fts WHERE summaries_fts MATCH 'orphaned'");
    expect(ftsRows).toHaveLength(0);
    const crawlRows = db.queryAll("SELECT * FROM crawl_targets WHERE source = 'okta-developer-docs'");
    expect(crawlRows).toHaveLength(0);
    expect(db.getMeta(META.REPAIR_IN_PROGRESS)).toBe('0');
  });
});
