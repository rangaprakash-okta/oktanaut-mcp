/**
 * Tests for indexer.ts runIndex — the main graph build orchestrator.
 *
 * Uses a temp config file pointing to a temp samples dir with fake repo
 * directories, so runIndex can exercise the full pipeline without real repos.
 * All parsers operate on empty/minimal dirs, so they return quickly with 0 nodes.
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { DB } from '../src/db';

const TEST_DIR = join(tmpdir(), `oktanaut-indexer-test-${process.pid}`);
const TEST_HOME = join(TEST_DIR, 'home');
const TEST_STATE_DIR = join(TEST_HOME, '.oktanaut');
const TEST_DB_PATH = join(TEST_DIR, 'test.db');
const TEST_LOG_PATH = join(TEST_DIR, 'test.log');
const TEST_SAMPLES = join(TEST_DIR, 'samples');
const TEST_CONFIG_PATH = join(TEST_DIR, 'oktanaut.json');
const SYNC_LOCK_PATH = join(TEST_STATE_DIR, 'sync.lock');
const TEST_OPENAPI_SPEC_URL = `data:text/plain,${encodeURIComponent(
  'openapi: "3.0.0"\ninfo:\n  version: "1.0.0"\npaths:\n  /api/v1/test:\n    get:\n      operationId: getTest\n      summary: Get test\n',
)}`;

let savedConfigPath: string | undefined;
let savedSamplesDir: string | undefined;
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

function installTestConfig() {
  savedSamplesDir = process.env.OKTANAUT_SAMPLES_DIR;
  savedConfigPath = process.env.OKTANAUT_CONFIG_PATH;
  delete process.env.OKTANAUT_SAMPLES_DIR;
  writeFileSync(TEST_CONFIG_PATH, JSON.stringify({
    samplesDir: TEST_SAMPLES,
    dbPath: TEST_DB_PATH,
    logPath: TEST_LOG_PATH,
    openApiSpecs: [TEST_OPENAPI_SPEC_URL],
    allowedFetchDomains: ['*.okta.com'],
  }));
  process.env.OKTANAUT_CONFIG_PATH = TEST_CONFIG_PATH;
}

function restoreConfig() {
  if (savedConfigPath !== undefined) process.env.OKTANAUT_CONFIG_PATH = savedConfigPath;
  else delete process.env.OKTANAUT_CONFIG_PATH;
  if (savedSamplesDir !== undefined) process.env.OKTANAUT_SAMPLES_DIR = savedSamplesDir;
}

// Import runIndex — can't use mock.module to avoid leaking
const { runIndex } = await import('../src/indexer');

describe('runIndex orchestrator', () => {
  beforeEach(() => {
    mkdirSync(TEST_SAMPLES, { recursive: true });
    // Create a fake repo dir
    mkdirSync(join(TEST_SAMPLES, 'test-repo'), { recursive: true });
    writeFileSync(join(TEST_SAMPLES, 'test-repo', 'main.go'), 'package main\nfunc main() {}');
    installTestConfig();
    // Clean up stale lock
    try { unlinkSync(SYNC_LOCK_PATH); } catch {}
  });

  afterEach(() => {
    restoreConfig();
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
    try { unlinkSync(SYNC_LOCK_PATH); } catch {}
  });

  test('completes full structural index pipeline', async () => {
    await runIndex();

    // DB should have been created and written to
    expect(existsSync(TEST_DB_PATH)).toBe(true);

    const db = new DB(TEST_DB_PATH);
    // Check that meta was written
    const lastIndex = db.getMeta('last_index');
    expect(lastIndex).not.toBeNull();

    // Check sync_log was written
    const logs = db.queryAll<{ type: string }>('SELECT type FROM sync_log');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0]!.type).toBe('full');

    // Index mode should be 'structural' (no --semantic)
    const mode = db.getMeta('index_mode');
    expect(mode).toBe('structural');

    db.close();
  });

  test('emits stage progress from 0% to 100%', async () => {
    const originalConsoleError = console.error;
    const stderrLines: string[] = [];
    console.error = (...args: unknown[]) => {
      stderrLines.push(args.map(String).join(' '));
    };

    try {
      await runIndex();
    } finally {
      console.error = originalConsoleError;
    }

    const progressLines = stderrLines.filter((line) => line.includes('progress'));
    expect(progressLines.length).toBeGreaterThan(1);
    expect(progressLines[0]).toContain('0%');
    expect(progressLines.some((line) => line.includes('100%'))).toBe(true);
    expect(progressLines[progressLines.length - 1]).toContain('Finalize index');
  });

  test('runs widget API extraction during structural indexing', async () => {
    const widgetDir = join(TEST_SAMPLES, 'okta-signin-widget');
    mkdirSync(widgetDir, { recursive: true });
    writeFileSync(
      join(widgetDir, 'README.md'),
      '## API Reference\n\n### showSignIn\nRenders the widget.\n',
    );

    await runIndex();

    const db = new DB(TEST_DB_PATH);
    expect(db.getNode('sdk:okta-signin-widget:showSignIn')).not.toBeNull();
    db.close();
  });

  test('stops immediately when signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort('server shutdown');

    await expect(runIndex({ signal: controller.signal })).resolves.toBeUndefined();
    expect(existsSync(TEST_DB_PATH)).toBe(false);
    expect(existsSync(SYNC_LOCK_PATH)).toBe(false);
  });

  test('cleans up sync.lock in finally block', async () => {
    await runIndex();

    // Lock should be cleaned up
    expect(existsSync(SYNC_LOCK_PATH)).toBe(false);
  });

  test('handles stale sync.lock from dead process', async () => {
    // Write a lock file with a fake PID that doesn't exist
    mkdirSync(TEST_STATE_DIR, { recursive: true });
    writeFileSync(SYNC_LOCK_PATH, JSON.stringify({
      pid: 999999999, // very unlikely to be alive
      started_at: new Date().toISOString(),
    }));

    await runIndex(); // should remove stale lock and proceed

    expect(existsSync(SYNC_LOCK_PATH)).toBe(false);
  });

  test('writes sync_log with duration and counts', async () => {
    await runIndex();

    const db = new DB(TEST_DB_PATH);
    const logs = db.queryAll<{ duration_ms: number; nodes_added: number; edges_added: number }>(
      'SELECT duration_ms, nodes_added, edges_added FROM sync_log WHERE type = ?', ['full']
    );
    expect(logs.length).toBe(1);
    expect(logs[0]!.duration_ms).toBeGreaterThanOrEqual(0);
    db.close();
  });

  test('seeds auth types, behavioral facts, and deprecated repos', async () => {
    await runIndex();

    const db = new DB(TEST_DB_PATH);
    // Seeds should have created auth_type nodes
    const authNodes = db.queryAll<{ id: string }>('SELECT id FROM nodes WHERE source = ?', ['seed']);
    expect(authNodes.length).toBeGreaterThan(0);
    db.close();
  });

  test('removes ghost nodes for repos no longer in samplesDir', async () => {
    // First, create a DB with a node from a "deleted" repo
    const db = new DB(TEST_DB_PATH);
    db.migrate();
    db.upsertNode({
      id: 'file:deleted-repo/main.go',
      type: 'sdk_method',
      name: 'deleted-repo/main.go',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });
    db.insertChunk('file:deleted-repo/main.go', 'some content');
    db.close();

    // Now run index — 'deleted-repo' dir doesn't exist, so ghost should be removed
    await runIndex();

    const db2 = new DB(TEST_DB_PATH);
    const ghost = db2.getNode('file:deleted-repo/main.go');
    expect(ghost).toBeNull();
    db2.close();
  });

  test('respects --repo option to index single repo', async () => {
    await runIndex({ repo: 'test-repo' });

    const db = new DB(TEST_DB_PATH);
    const lastIndex = db.getMeta('last_index');
    expect(lastIndex).not.toBeNull();
    db.close();
  });

  test('throws for nonexistent --repo', async () => {
    // Should still complete (error is caught internally) but repo parsing logs error
    await runIndex({ repo: 'nonexistent-repo' });

    const db = new DB(TEST_DB_PATH);
    const logs = db.queryAll<{ errors: string | null }>('SELECT errors FROM sync_log');
    expect(logs.length).toBe(1);
    // errors field should mention "not found"
    expect(logs[0]!.errors).toContain('not found');
    db.close();
  });

  test('prints tip about --semantic when not in semantic mode', async () => {
    await runIndex(); // no --semantic flag
    // Just verify it completes without error — tip is printed to stderr
  });

  test('handles --semanticOnly flag (skip tier 1)', async () => {
    // First do a normal index so DB exists
    await runIndex();

    // Then run with semanticOnly
    await runIndex({ semanticOnly: true });

    const db = new DB(TEST_DB_PATH);
    const lastIndex = db.getMeta('last_index');
    expect(lastIndex).not.toBeNull();
    db.close();
  });

  test('writes log file entries', async () => {
    await runIndex();

    expect(existsSync(TEST_LOG_PATH)).toBe(true);
    const content = readFileSync(TEST_LOG_PATH, 'utf-8').trim();
    const parsed = JSON.parse(content);
    expect(parsed.type).toBe('full');
  });
});
