/**
 * Smoke tests for runStatus() — verifies it does not throw in various scenarios.
 *
 * runStatus() calls loadConfig() which opens the DB from config.dbPath.
 * Uses OKTANAUT_CONFIG_PATH env var to point to a temp config file,
 * so the default user config path is never touched.
 */
import { expect, test, describe, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DB } from '../src/db';
import { META } from '../src/meta';
import { runStatus } from '../src/status';
import { HAIKU_FALLBACK } from '../src/config';

const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '');
}

type ConsoleLogFn = (...args: unknown[]) => void;

describe('runStatus() — smoke tests', () => {
  let tmpDir: string;
  let testDbPath: string;
  let testConfigPath: string;
  let savedEnvConfigPath: string | undefined;
  let savedEnvSamplesDir: string | undefined;

  async function captureStatusOutput(): Promise<string> {
    const originalLog = Reflect.get(console, 'log') as ConsoleLogFn;
    const output: string[] = [];
    Reflect.set(console, 'log', (...args: unknown[]) => {
      output.push(args.map(arg => String(arg)).join(' '));
    });

    try {
      await runStatus();
      return stripAnsi(output.join('\n'));
    } finally {
      Reflect.set(console, 'log', originalLog);
    }
  }

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'oktanaut-status-test-'));
    testDbPath = join(tmpDir, 'test.db');
    testConfigPath = join(tmpDir, 'oktanaut.json');

    // Save original env state
    savedEnvConfigPath = process.env.OKTANAUT_CONFIG_PATH;
    savedEnvSamplesDir = process.env.OKTANAUT_SAMPLES_DIR;
    delete process.env.OKTANAUT_SAMPLES_DIR;

    // Write temp config in temp dir (never touches the default user config path)
    writeFileSync(testConfigPath, JSON.stringify({
      samplesDir: '/tmp',
      dbPath: testDbPath,
      openApiSpecs: [
        'https://example.com/management-minimal.yaml',
        'https://example.com/oauth-minimal.yaml',
      ],
    }));
    process.env.OKTANAUT_CONFIG_PATH = testConfigPath;

    // Create and migrate the temp DB so statSync works
    const db = new DB(testDbPath);
    db.migrate();
    db.close();
  });

  afterAll(() => {
    // Restore env vars
    if (savedEnvConfigPath !== undefined) process.env.OKTANAUT_CONFIG_PATH = savedEnvConfigPath;
    else delete process.env.OKTANAUT_CONFIG_PATH;
    if (savedEnvSamplesDir !== undefined) process.env.OKTANAUT_SAMPLES_DIR = savedEnvSamplesDir;

    // Clean up temp dir
    try { rmSync(tmpDir, { recursive: true }); } catch {}
  });

  beforeEach(() => {
    // Reset DB file to a truly fresh state for each test.
    try { rmSync(testDbPath, { force: true }); } catch {}
    try { rmSync(`${testDbPath}-wal`, { force: true }); } catch {}
    try { rmSync(`${testDbPath}-shm`, { force: true }); } catch {}
    const db = new DB(testDbPath);
    db.migrate();
    db.close();
  });

  test('does not throw when health_log is empty', async () => {
    // Fresh DB has no health_log entries
    await expect(runStatus()).resolves.toBeUndefined();
  });

  test('does not throw when health_log has rows with all fields populated', async () => {
    const db = new DB(testDbPath);
    db.migrate();
    db.writeHealthLog({
      source: 'sdk_repos',
      status: 'ok',
      nodesAdded: 10,
      edgesAdded: 5,
      durationMs: 1234,
    });
    db.writeHealthLog({
      source: 'openapi',
      status: 'ok',
      nodesAdded: 0,
      edgesAdded: 0,
      durationMs: 567,
    });
    db.close();

    await expect(runStatus()).resolves.toBeUndefined();
  });

  test('does not throw when LAST_REFRESH_ERROR contains malformed JSON', async () => {
    const db = new DB(testDbPath);
    db.migrate();
    db.setMeta(META.LAST_REFRESH_ERROR, 'not valid json {{{');
    db.close();

    // runStatus catches JSON.parse errors in the health log section
    await expect(runStatus()).resolves.toBeUndefined();
  });

  test('does not throw when LAST_REFRESH_ERROR contains valid JSON', async () => {
    const db = new DB(testDbPath);
    db.migrate();
    db.setMeta(META.LAST_REFRESH_ERROR, JSON.stringify({
      source: 'sdk_repos',
      message: 'connection refused',
      at: new Date().toISOString(),
    }));
    db.close();

    await expect(runStatus()).resolves.toBeUndefined();
  });

  test('does not throw when index is fresh (recent sync)', async () => {
    const db = new DB(testDbPath);
    db.migrate();
    db.writeSyncLog({
      type: 'index',
      duration_ms: 5000,
      repos_processed: 71,
      nodes_added: 100,
      edges_added: 50,
      parity_gaps: 0,
      breaking_changes: 0,
      errors: '[]',
    });
    db.close();

    await expect(runStatus()).resolves.toBeUndefined();
  });

  test('does not throw when index is stale (>24h old sync)', async () => {
    const db = new DB(testDbPath);
    db.migrate();
    const staleDate = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();

    // Manually insert a sync_log entry with a stale timestamp
    db.queryAll(
      `INSERT INTO sync_log (ran_at, type, duration_ms, repos_processed, nodes_added, edges_added, parity_gaps, breaking_changes, errors)
       VALUES (?, 'index', 5000, 71, 100, 50, 0, 0, '[]')`,
      [staleDate]
    );
    db.close();

    await expect(runStatus()).resolves.toBeUndefined();
  });

  test('renders live coverage summary instead of hardcoded SDK/spec/gap placeholders', async () => {
    const db = new DB(testDbPath);
    db.migrate();
    db.upsertNode({
      id: 'sdk_method:okta-sdk-golang:ListUsers',
      type: 'sdk_method',
      name: 'ListUsers',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });
    db.upsertNode({
      id: 'sdk:okta-signin-widget:showSignIn',
      type: 'sdk_method',
      name: 'showSignIn',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });
    db.upsertNode({
      id: 'endpoint:GET /users',
      type: 'endpoint',
      name: 'GET /users',
      source: 'openapi',
      metadata: { specFamilies: ['management'] },
      indexed_at: new Date().toISOString(),
    });
    db.upsertNode({
      id: 'endpoint:POST /users',
      type: 'endpoint',
      name: 'POST /users',
      source: 'openapi',
      metadata: { specFamilies: ['oauth'] },
      indexed_at: new Date().toISOString(),
    });
    db.upsertNode({
      id: 'openapi:management-spec',
      type: 'knowledge_article',
      name: 'Okta Management OpenAPI Spec',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });
    db.insertChunk('endpoint:GET /users', 'Gets users');
    db.upsertManifestSpec('okta-sdk-golang', 'openapi.yaml', 'openapi3', 2);
    db.insertManifestGap('unindexed_repo', 'okta-oidc-ios', 'Missing from index', 'high');
    db.upsertEdge({
      from_id: 'sdk_method:okta-sdk-golang:ListUsers',
      to_id: 'openapi:management-spec',
      relationship: 'PARITY_GAP',
      confidence: 0.85,
      source: 'openapi',
      detected_at: new Date().toISOString(),
    });
    db.close();

    const output = await captureStatusOutput();
    expect(output).toContain('At a Glance');
    expect(output).toContain('Coverage Map');
    expect(output).toContain('SDKs:      2 families · 2 methods');
    expect(output).toContain('OpenAPI:   2 spec families · 2 endpoints · 50% chunked');
    expect(output).toContain('Gaps:      1 parity · 1 manifest');
    expect(output).toContain('OpenAPI set [management | oauth] 2 indexed');
    expect(output).toContain('Repos        [');
    expect(output).not.toContain('Specs:     okta-management');
    expect(output).not.toContain('Gaps:      (none)');
  });

  test('falls back to configured OpenAPI families when legacy endpoint metadata has no family identity', async () => {
    const db = new DB(testDbPath);
    db.migrate();
    db.upsertNode({
      id: 'endpoint:GET /groups',
      type: 'endpoint',
      name: 'GET /groups',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });
    db.insertChunk('endpoint:GET /groups', 'Gets groups');
    db.close();

    const output = await captureStatusOutput();
    expect(output).toContain('OpenAPI:   2 spec families · 1 endpoints · 100% chunked');
    expect(output).toContain('OpenAPI set [management | oauth] 2 indexed');
  });

  test('handles crawl candidates', async () => {
    const db = new DB(testDbPath);
    db.migrate();
    db.queryAll(
      `INSERT INTO crawl_candidates (url, times_requested, promoted, first_seen) VALUES (?, 5, 0, ?)`,
      ['https://help.okta.com/candidate', new Date().toISOString()]
    );
    db.close();

    await expect(runStatus()).resolves.toBeUndefined();
  });

  test('handles LLM cost summary data', async () => {
    const db = new DB(testDbPath);
    db.migrate();
    db.logLLMUsage('summarize', HAIKU_FALLBACK, 1000, 200, 0.001);
    db.logLLMUsage('extract-edges', HAIKU_FALLBACK, 500, 100, 0.0005);
    db.close();

    await expect(runStatus()).resolves.toBeUndefined();
  });

  test('handles summarizer status in meta', async () => {
    const db = new DB(testDbPath);
    db.migrate();
    db.setMeta(META.LAST_SUMMARIZER_STATUS, 'completed');
    db.close();

    await expect(runStatus()).resolves.toBeUndefined();
  });

  test('handles stale edges count', async () => {
    const db = new DB(testDbPath);
    db.migrate();
    // Create nodes and a stale edge
    db.upsertNode({ id: 'test:a', type: 'endpoint', name: 'a', source: 'openapi', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'test:b', type: 'sdk_method', name: 'b', source: 'sdk', indexed_at: new Date().toISOString() });
    db.upsertEdge({
      from_id: 'test:a', to_id: 'test:b', relationship: 'IMPLEMENTED_BY',
      confidence: 0.9, source: 'sdk', metadata: { statement: 'test' },
      detected_at: new Date().toISOString(),
    });
    db.flagStaleEdge('test:a', 'test:b', 'IMPLEMENTED_BY', 'test_reason');
    db.close();

    await expect(runStatus()).resolves.toBeUndefined();
  });

  test('handles log file with recent queries', async () => {
    // Write log entries to the log file
    const { writeFileSync: wfs } = require('fs');
    const logPath = join(tmpDir, 'query-test.log');
    const logEntry = JSON.stringify({
      ts: new Date().toISOString(),
      tool: 'search',
      input: '{"query":"test query"}',
      edges_found: 3,
      verdict: 'CONFIRMED',
      duration_ms: 50,
    });
    wfs(logPath, logEntry + '\n');

    // Temporarily update temp config to point to this log
    const configContent = JSON.parse(readFileSync(testConfigPath, 'utf-8'));
    configContent.logPath = logPath;
    writeFileSync(testConfigPath, JSON.stringify(configContent));

    await expect(runStatus()).resolves.toBeUndefined();

    // Restore temp config
    configContent.logPath = undefined;
    writeFileSync(testConfigPath, JSON.stringify(configContent));
  });
});
