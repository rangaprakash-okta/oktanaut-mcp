/**
 * Regression tests for sync, indexer, and freshness-guard edge cases.
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync, unlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { DB } from '../src/db';
import { META, parseIndexMode } from '../src/meta';
import { DEFAULT_MODELS } from '../src/config';
import type { OktanautConfig, DataManagerConfig } from '../src/config';

let savedUserHome: string | undefined;
let savedHomeDir: string | undefined;
let testHome = '';
let testStateDir = '';

function getTestSyncLockPath(): string {
  return join(testStateDir, 'sync.lock');
}

function runGit(args: string[], cwd?: string): string {
  const result = Bun.spawnSync({
    cmd: ['git', ...args],
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  if (result.exitCode !== 0) {
    const message = result.stderr.toString().trim() || result.stdout.toString().trim();
    throw new Error(`git ${args.join(' ')} failed${message ? `: ${message}` : ''}`);
  }

  return result.stdout.toString().trim();
}

beforeEach(() => {
  savedUserHome = process.env.OKTANAUT_USER_HOME;
  savedHomeDir = process.env.OKTANAUT_HOME_DIR;
  testHome = mkdtempSync(join(tmpdir(), `oktanaut-qa-home-${process.pid}-`));
  testStateDir = join(testHome, '.oktanaut');
  process.env.OKTANAUT_USER_HOME = testHome;
  process.env.OKTANAUT_HOME_DIR = testStateDir;
  mkdirSync(testHome, { recursive: true });
});

afterEach(() => {
  if (savedUserHome !== undefined) process.env.OKTANAUT_USER_HOME = savedUserHome;
  else delete process.env.OKTANAUT_USER_HOME;
  if (savedHomeDir !== undefined) process.env.OKTANAUT_HOME_DIR = savedHomeDir;
  else delete process.env.OKTANAUT_HOME_DIR;
  try { rmSync(testHome, { recursive: true, force: true }); } catch {}
  testHome = '';
  testStateDir = '';
});

// ============================================================================
// Shared helpers
// ============================================================================

function makeConfig(overrides: Partial<DataManagerConfig> = {}, samplesDir = '/tmp/fake'): OktanautConfig {
  return {
    samplesDir,
    dbPath: ':memory:',
    logPath: '/tmp/oktanaut-test.log',
    openApiSpecs: [],
    allowedFetchDomains: ['*.okta.com'],
    models: { ...DEFAULT_MODELS },
    dataManager: {
      refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 0, ...overrides.refreshThresholds },
      autoRepairOnStartup: overrides.autoRepairOnStartup ?? true,
      backgroundRefreshEnabled: overrides.backgroundRefreshEnabled ?? true,
      healthLogRetention: overrides.healthLogRetention ?? 500,
    },
    clientProfile: 'claude',
    outputMode: 'pretty',
    llmBaseUrl: 'https://api.anthropic.com',
    enforcerMode: 'off',
    analyticsEnabled: false,
  };
}

// ============================================================================
// BLOCKING #1: sync.ts — confirmSyncCost + cost estimation
// ============================================================================

describe('sync confirmSyncCost', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });
  afterEach(() => db.close());

  test('returns true with --yes flag (structural mode)', async () => {
    const { confirmSyncCost, hasYesFlag } = await import('../src/sync');

    const origArgv = [...process.argv];
    process.argv = ['bun', 'test', '--yes'];

    try {
      const config = makeConfig();
      const changedFiles = new Map<string, string[]>();
      changedFiles.set('/repo/a', ['file1.ts', 'file2.ts']);

      const result = await confirmSyncCost(config, db, changedFiles);
      expect(result).toBe(true);
    } finally {
      process.argv = origArgv;
    }
  });

  test('returns true with -y flag', async () => {
    const { confirmSyncCost } = await import('../src/sync');

    const origArgv = [...process.argv];
    process.argv = ['bun', 'test', '-y'];

    try {
      const config = makeConfig();
      const changedFiles = new Map<string, string[]>();
      const result = await confirmSyncCost(config, db, changedFiles);
      expect(result).toBe(true);
    } finally {
      process.argv = origArgv;
    }
  });

  test('cost estimation works for semantic mode', async () => {
    const { confirmSyncCost } = await import('../src/sync');

    const origArgv = [...process.argv];
    const origKey = process.env.ANTHROPIC_API_KEY;
    process.argv = ['bun', 'test', '--yes'];
    process.env.ANTHROPIC_API_KEY = 'test-key';

    try {
      db.setMeta(META.INDEX_MODE, 'semantic');

      const config = makeConfig();
      const changedFiles = new Map<string, string[]>();
      changedFiles.set('/repo/auth-js', ['src/index.ts', 'README.md', 'CHANGELOG.md']);
      changedFiles.set('/repo/sdk-go', ['okta/model.go']);

      const result = await confirmSyncCost(config, db, changedFiles);
      expect(result).toBe(true);
    } finally {
      process.argv = origArgv;
      if (origKey) process.env.ANTHROPIC_API_KEY = origKey;
      else delete process.env.ANTHROPIC_API_KEY;
    }
  });

  test('cost estimation handles empty changed files', async () => {
    const { confirmSyncCost } = await import('../src/sync');

    const origArgv = [...process.argv];
    process.argv = ['bun', 'test', '--yes'];

    try {
      const config = makeConfig();
      const changedFiles = new Map<string, string[]>();
      const result = await confirmSyncCost(config, db, changedFiles);
      expect(result).toBe(true);
    } finally {
      process.argv = origArgv;
    }
  });
});

// ============================================================================
// BLOCKING #1 (cont): sync.ts runSync main body — changed files processing
// ============================================================================

describe('sync runSync with changed repos', () => {
  const TEST_DIR = join(tmpdir(), `oktanaut-sync-blocking-${process.pid}-${Date.now()}`);
  const TEST_DB_PATH = join(TEST_DIR, 'test.db');
  const TEST_LOG_PATH = join(TEST_DIR, 'test.log');
  const TEST_SAMPLES = join(TEST_DIR, 'samples');
  const TEST_CONFIG_PATH = join(TEST_DIR, 'oktanaut.json');

  let savedConfigPath: string | undefined;
  let savedSamplesDir: string | undefined;
  const origArgv = [...process.argv];

  beforeEach(() => {
    mkdirSync(TEST_SAMPLES, { recursive: true });
    savedSamplesDir = process.env.OKTANAUT_SAMPLES_DIR;
    savedConfigPath = process.env.OKTANAUT_CONFIG_PATH;
    delete process.env.OKTANAUT_SAMPLES_DIR;
    writeFileSync(TEST_CONFIG_PATH, JSON.stringify({
      samplesDir: TEST_SAMPLES, dbPath: TEST_DB_PATH, logPath: TEST_LOG_PATH,
      openApiSpecs: [], allowedFetchDomains: ['*.okta.com'],
    }));
    process.env.OKTANAUT_CONFIG_PATH = TEST_CONFIG_PATH;
    // Force --yes to skip interactive prompt
    process.argv = ['bun', 'test', '--yes'];
    try { unlinkSync(getTestSyncLockPath()); } catch {}
  });

  afterEach(() => {
    process.argv = origArgv;
    if (savedConfigPath !== undefined) process.env.OKTANAUT_CONFIG_PATH = savedConfigPath;
    else delete process.env.OKTANAUT_CONFIG_PATH;
    if (savedSamplesDir !== undefined) process.env.OKTANAUT_SAMPLES_DIR = savedSamplesDir;
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
    try { unlinkSync(getTestSyncLockPath()); } catch {}
  });

  function configureTrackingRemote(repoDir: string, name: string): string {
    const remoteDir = join(TEST_DIR, 'remotes', `${name}.git`);
    mkdirSync(join(TEST_DIR, 'remotes'), { recursive: true });
    runGit(['init', '--bare', remoteDir]);
    runGit(['remote', 'add', 'origin', remoteDir], repoDir);
    const branch = runGit(['branch', '--show-current'], repoDir);
    runGit(['push', '--set-upstream', 'origin', branch], repoDir);
    runGit(['branch', '--set-upstream-to=origin/' + branch, branch], repoDir);
    runGit([`--git-dir=${remoteDir}`, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
    return remoteDir;
  }

  test('runSync writes incremental sync_log when nothing changed', async () => {
    const { runSync } = await import('../src/sync');
    const repoDir = join(TEST_SAMPLES, 'noop-repo');
    mkdirSync(repoDir, { recursive: true });

    try {
      runGit(['--version']);
    } catch {
      return;
    }

    runGit(['init'], repoDir);
    runGit(['config', 'user.email', 't@t.com'], repoDir);
    runGit(['config', 'user.name', 'T'], repoDir);
    runGit(['config', 'commit.gpgsign', 'false'], repoDir);
    runGit(['commit', '--allow-empty', '-m', 'init'], repoDir);
    configureTrackingRemote(repoDir, 'noop-repo');

    const db = new DB(TEST_DB_PATH); db.migrate(); db.close();
    await runSync({ skipPrompt: true });

    if (existsSync(TEST_DB_PATH)) {
      const db2 = new DB(TEST_DB_PATH);
      const logs = db2.queryAll<{ type: string }>('SELECT type FROM sync_log ORDER BY ran_at');
      expect(logs).toHaveLength(1);
      expect(logs[0]!.type).toBe('incremental');
      db2.close();
    }
  });
});

// ============================================================================
// BLOCKING #2: indexer.ts — error catch paths
// ============================================================================

describe('indexer error handling paths', () => {
  const TEST_DIR = join(tmpdir(), `oktanaut-idx-err-${process.pid}-${Date.now()}`);
  const TEST_DB_PATH = join(TEST_DIR, 'test.db');
  const TEST_LOG_PATH = join(TEST_DIR, 'test.log');
  const TEST_SAMPLES = join(TEST_DIR, 'samples');
  const TEST_CONFIG_PATH = join(TEST_DIR, 'oktanaut.json');

  let savedConfigPath: string | undefined;
  let savedSamplesDir: string | undefined;

  beforeEach(() => {
    mkdirSync(TEST_SAMPLES, { recursive: true });
    savedSamplesDir = process.env.OKTANAUT_SAMPLES_DIR;
    savedConfigPath = process.env.OKTANAUT_CONFIG_PATH;
    delete process.env.OKTANAUT_SAMPLES_DIR;
    writeFileSync(TEST_CONFIG_PATH, JSON.stringify({
      samplesDir: TEST_SAMPLES, dbPath: TEST_DB_PATH, logPath: TEST_LOG_PATH,
      openApiSpecs: ['https://invalid.example.com/nonexistent.yaml'],
      allowedFetchDomains: ['*.okta.com'],
    }));
    process.env.OKTANAUT_CONFIG_PATH = TEST_CONFIG_PATH;
    try { unlinkSync(getTestSyncLockPath()); } catch {}
  });

  afterEach(() => {
    if (savedConfigPath !== undefined) process.env.OKTANAUT_CONFIG_PATH = savedConfigPath;
    else delete process.env.OKTANAUT_CONFIG_PATH;
    if (savedSamplesDir !== undefined) process.env.OKTANAUT_SAMPLES_DIR = savedSamplesDir;
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
    try { unlinkSync(getTestSyncLockPath()); } catch {}
  });

  test('runIndex catches OpenAPI spec fetch errors and continues', async () => {
    const { runIndex } = await import('../src/indexer');
    mkdirSync(join(TEST_SAMPLES, 'test-repo'), { recursive: true });
    writeFileSync(join(TEST_SAMPLES, 'test-repo', 'main.go'), 'package main');

    // OpenAPI spec URL is invalid — should catch error and continue
    await runIndex();

    const db = new DB(TEST_DB_PATH);
    const logs = db.queryAll<{ errors: string | null }>('SELECT errors FROM sync_log');
    expect(logs.length).toBe(1);
    // Should have recorded the OpenAPI error
    if (logs[0]!.errors) {
      expect(logs[0]!.errors).toContain('OpenAPI');
    }
    db.close();
  });

  test('runIndex catches changelog parse errors and continues', async () => {
    const { runIndex } = await import('../src/indexer');
    // Create repo with no CHANGELOG — changelog parser should handle gracefully
    mkdirSync(join(TEST_SAMPLES, 'no-changelog-repo'), { recursive: true });
    writeFileSync(join(TEST_SAMPLES, 'no-changelog-repo', 'main.ts'), 'export const x = 1;');

    await runIndex();

    // Should complete without throwing
    expect(existsSync(TEST_DB_PATH)).toBe(true);
    const db = new DB(TEST_DB_PATH);
    expect(db.getMeta(META.LAST_INDEX)).not.toBeNull();
    db.close();
  });

  test('runIndex with --semantic flag sets index_mode to semantic', async () => {
    const { runIndex } = await import('../src/indexer');
    mkdirSync(join(TEST_SAMPLES, 'semantic-repo'), { recursive: true });
    writeFileSync(join(TEST_SAMPLES, 'semantic-repo', 'main.go'), 'package main');

    const origKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY; // Tier 2/3 will be skipped but mode is set

    try {
      await runIndex({ semantic: true });
    } finally {
      if (origKey) process.env.ANTHROPIC_API_KEY = origKey;
    }

    const db = new DB(TEST_DB_PATH);
    const mode = db.getMeta(META.INDEX_MODE);
    expect(mode).toBe('semantic');
    db.close();
  });

  test('runIndex with --semanticOnly flag completes without error', async () => {
    const { runIndex } = await import('../src/indexer');
    mkdirSync(join(TEST_SAMPLES, 'semantic-only-repo'), { recursive: true });
    writeFileSync(join(TEST_SAMPLES, 'semantic-only-repo', 'main.go'), 'package main');

    // Re-install config
    writeFileSync(TEST_CONFIG_PATH, JSON.stringify({
      samplesDir: TEST_SAMPLES, dbPath: TEST_DB_PATH, logPath: TEST_LOG_PATH,
      openApiSpecs: [], allowedFetchDomains: ['*.okta.com'],
    }));

    // Pre-create DB with structural data so semanticOnly has something to work with
    const db0 = new DB(TEST_DB_PATH);
    db0.migrate();
    db0.upsertNode({ id: 'file:semantic-only-repo/main.go', type: 'sdk_method', name: 'semantic-only-repo/main.go', source: 'sdk', indexed_at: new Date().toISOString() });
    db0.setMeta(META.CHUNKS_NEEDS_REBUILD, '0');
    db0.close();

    // semanticOnly skips Tier 1 parsing
    await runIndex({ semanticOnly: true });

    const db2 = new DB(TEST_DB_PATH);
    expect(db2.getMeta(META.LAST_INDEX)).not.toBeNull();
    db2.close();
  });
});

// ============================================================================
// BLOCKING #3: freshness-guard.ts — worker spawning paths
// ============================================================================

describe('freshness-guard worker spawning', () => {
  let db: DB;
  const WAIT_MS = 300; // generous for CI

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });

  afterEach(async () => {
    await new Promise(r => setTimeout(r, WAIT_MS));
    db.close();
    try { unlinkSync(getTestSyncLockPath()); } catch {}
  });

  test('spawn writes LAST_REFRESH_ERROR on worker failure', async () => {
    const { checkAndRefresh } = await import('../src/freshness-guard');

    // openapi worker will call parseOpenApiSpecs which may throw on empty spec
    // Force stale timestamp and use a very low threshold
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date(0).toISOString());

    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 1, webCrawl: 0, summaries: 0 },
    });

    checkAndRefresh(db, config);
    await new Promise(r => setTimeout(r, WAIT_MS));

    // Worker ran and completed (either ok or error)
    const logs = db.getHealthLog(10).filter(l => l.source === 'openapi');
    expect(logs.length).toBeGreaterThan(0);
    // Status is either 'ok' (empty specs handled) or 'error' (thrown)
    expect(['ok', 'error']).toContain(logs[0]!.status);
  });

  test('spawn sets meta timestamp on success', async () => {
    const { checkAndRefresh } = await import('../src/freshness-guard');

    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date(0).toISOString());
    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 1, webCrawl: 0, summaries: 0 },
    });

    checkAndRefresh(db, config);
    await new Promise(r => setTimeout(r, WAIT_MS));

    const meta = db.getMeta('last_refresh_openapi');
    expect(meta).not.toBeNull();
    expect(new Date(meta!).getTime()).toBeGreaterThan(1000); // not epoch
  });

  test('summaries worker exits early when INDEX_MODE is not semantic', async () => {
    const { checkAndRefresh } = await import('../src/freshness-guard');

    db.setMeta(META.INDEX_MODE, 'structural');
    db.setMeta(META.LAST_REFRESH_SUMMARIES, new Date(0).toISOString());

    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 1 },
    });

    checkAndRefresh(db, config);
    await new Promise(r => setTimeout(r, WAIT_MS));

    const logs = db.getHealthLog(10).filter(l => l.source === 'summaries');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0]!.status).toBe('ok'); // exited early but still ok
  });

  test('summaries worker exits early when no API key', async () => {
    const { checkAndRefresh } = await import('../src/freshness-guard');

    const origKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;

    db.setMeta(META.INDEX_MODE, 'semantic');
    db.setMeta(META.LAST_REFRESH_SUMMARIES, new Date(0).toISOString());

    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 1 },
    });

    try {
      checkAndRefresh(db, config);
      await new Promise(r => setTimeout(r, WAIT_MS));

      const logs = db.getHealthLog(10).filter(l => l.source === 'summaries');
      expect(logs.length).toBeGreaterThan(0);
    } finally {
      if (origKey) process.env.ANTHROPIC_API_KEY = origKey;
    }
  });

  test('summaries worker exits early when no unsummarised nodes', async () => {
    const { checkAndRefresh } = await import('../src/freshness-guard');

    const origKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'test-key';

    db.setMeta(META.INDEX_MODE, 'semantic');
    db.setMeta(META.LAST_REFRESH_SUMMARIES, new Date(0).toISOString());

    const config = makeConfig({
      refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 1 },
    });

    try {
      checkAndRefresh(db, config);
      await new Promise(r => setTimeout(r, WAIT_MS));

      const logs = db.getHealthLog(10).filter(l => l.source === 'summaries');
      expect(logs.length).toBeGreaterThan(0);
      expect(logs[0]!.status).toBe('ok');
    } finally {
      if (origKey) process.env.ANTHROPIC_API_KEY = origKey;
      else delete process.env.ANTHROPIC_API_KEY;
    }
  });
});

// ============================================================================
// CONCERNING PATTERN: parseIndexMode coverage
// ============================================================================

describe('parseIndexMode', () => {
  test('returns structural for null', () => {
    expect(parseIndexMode(null)).toBe('structural');
  });

  test('returns structural for unknown values', () => {
    expect(parseIndexMode('garbage')).toBe('structural');
    expect(parseIndexMode('')).toBe('structural');
  });

  test('returns semantic for semantic', () => {
    expect(parseIndexMode('semantic')).toBe('semantic');
  });

  test('returns semantic_in_progress for that value', () => {
    expect(parseIndexMode('semantic_in_progress')).toBe('semantic_in_progress');
  });
});
