/**
 * Mock-dependent tests for crawler.ts main loop (runCrawl).
 *
 * Uses mock.module() to intercept loadConfig and Logger imports,
 * plus globalThis.fetch to simulate HTTP responses.
 * Each test uses a temp DB file so runCrawl's internal `new DB(config.dbPath)` works.
 */
import { expect, test, describe, beforeEach, afterEach, mock } from 'bun:test';
import { mkdirSync, rmSync, existsSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { DB } from '../src/db';

// ---------------------------------------------------------------------------
// Temp directory for each run
// ---------------------------------------------------------------------------
const TEST_DIR = join(tmpdir(), `oktanaut-crawl-test-${process.pid}`);
const TEST_HOME = join(TEST_DIR, 'home');
const TEST_STATE_DIR = join(TEST_HOME, '.oktanaut');
const TEST_DB_PATH = join(TEST_DIR, 'test.db');
const TEST_LOG_PATH = join(TEST_DIR, 'test.log');
const CRAWL_LOCK_PATH = join(TEST_STATE_DIR, 'crawl.lock');

const TEST_CONFIG_PATH = join(TEST_DIR, 'oktanaut.json');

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

function installTempConfig() {
  savedSamplesDir = process.env.OKTANAUT_SAMPLES_DIR;
  savedConfigPath = process.env.OKTANAUT_CONFIG_PATH;
  delete process.env.OKTANAUT_SAMPLES_DIR;

  const config = {
    samplesDir: TEST_DIR,
    dbPath: TEST_DB_PATH,
    logPath: TEST_LOG_PATH,
    openApiSpecs: [],
    allowedFetchDomains: ['*.okta.com', 'github.com/okta/*'],
  };
  writeFileSync(TEST_CONFIG_PATH, JSON.stringify(config));
  process.env.OKTANAUT_CONFIG_PATH = TEST_CONFIG_PATH;
}

function restoreConfig() {
  if (savedConfigPath !== undefined) process.env.OKTANAUT_CONFIG_PATH = savedConfigPath;
  else delete process.env.OKTANAUT_CONFIG_PATH;
  if (savedSamplesDir !== undefined) process.env.OKTANAUT_SAMPLES_DIR = savedSamplesDir;
}

// Import normally (no mock.module needed)
const { runCrawl } = await import('../src/crawler');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
let originalFetch: typeof globalThis.fetch;

function seedDb(): DB {
  const db = new DB(TEST_DB_PATH);
  db.migrate();
  return db;
}

function addTarget(db: DB, url: string) {
  db.queryAll(
    `INSERT OR IGNORE INTO crawl_targets (url, policy, source, added_at) VALUES (?, '30d', 'test', ?)`,
    [url, new Date().toISOString()]
  );
}

function makeHtml(title: string, bodyText: string = '') {
  // Needs > 200 chars to pass JS-rendered check
  const padding = 'x'.repeat(300);
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${bodyText}${padding}</p></body></html>`;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe('runCrawl main loop', () => {
  beforeEach(() => {
    mkdirSync(TEST_DIR, { recursive: true });
    installTempConfig();
    // Remove stale lock file from prior test
    if (existsSync(CRAWL_LOCK_PATH)) {
      try { rmSync(CRAWL_LOCK_PATH); } catch {}
    }
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    restoreConfig();
    // Clean up DB file
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
  });

  test('crawls seeded target and creates help_doc node + cache', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/test-page');
    db.close();

    const html = makeHtml('Test Page', 'Some content about Okta.');
    globalThis.fetch = mock(async () => new Response(html, { status: 200 })) as unknown as typeof fetch;

    await runCrawl();

    // Verify results
    const db2 = new DB(TEST_DB_PATH);
    const node = db2.getNode('web:https://help.okta.com/oie/test-page');
    expect(node).not.toBeNull();
    expect(node!.type).toBe('help_doc');
    expect(node!.name).toContain('Test Page');

    const cached = db2.getCached('https://help.okta.com/oie/test-page');
    expect(cached).not.toBeNull();
    expect(cached!.markdown).toContain('Test Page');
    db2.close();
  });

  test('handles 304 not-modified by skipping', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/cached-page');
    // Pre-populate cache so If-Modified-Since header is sent
    db.putCache('https://help.okta.com/oie/cached-page', '# Cached', '30d', undefined, 200);
    db.close();

    globalThis.fetch = mock(async () => new Response(null, { status: 304 })) as unknown as typeof fetch;

    await runCrawl();

    // Node should NOT be created (304 means no new content)
    const db2 = new DB(TEST_DB_PATH);
    const node = db2.getNode('web:https://help.okta.com/oie/cached-page');
    expect(node).toBeNull();
    db2.close();
  });

  test('follows allowlisted relative redirects and keeps web node ids', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/original-page');
    db.upsertNode({
      id: 'endpoint:GET /api/v1/users',
      type: 'endpoint',
      name: 'GET /api/v1/users',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });
    db.close();

    const fetchMock = mock(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === 'https://help.okta.com/oie/original-page') {
        return new Response('', {
          status: 302,
          headers: { Location: '/oie/canonical-page' },
        });
      }

      if (url === 'https://help.okta.com/oie/canonical-page') {
        return new Response(
          makeHtml('Canonical Page', 'Use the /api/v1/users endpoint to list users.'),
          { status: 200 },
        );
      }

      return new Response('unexpected', { status: 500 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await runCrawl();

    const calledUrls = fetchMock.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(calledUrls).toContain('https://help.okta.com/oie/canonical-page');

    const db2 = new DB(TEST_DB_PATH);
    // After redirect canonicalization, the node should be stored under the canonical URL
    expect(db2.getNode('web:https://help.okta.com/oie/canonical-page')).not.toBeNull();
    expect(db2.getNode('help:https://help.okta.com/oie/original-page')).toBeNull();
    const edges = db2.queryAll<{ relationship: string }>(
      `SELECT relationship FROM edges WHERE to_id = ?`,
      ['web:https://help.okta.com/oie/canonical-page']
    );
    expect(edges.length).toBeGreaterThan(0);
    db2.close();
  });

  test('does not follow redirects to disallowed domains', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/redirect-away');
    db.close();

    const fetchMock = mock(async () => new Response('', {
      status: 301,
      headers: { Location: 'https://evil.com/phish' },
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await runCrawl();

    const calledUrls = fetchMock.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(calledUrls.some((url: string) => url.includes('evil.com'))).toBe(false);

    const db2 = new DB(TEST_DB_PATH);
    expect(db2.getNode('web:https://help.okta.com/oie/redirect-away')).toBeNull();
    db2.close();
  });

  test('follows multi-hop redirects (up to 3 hops)', async () => {
    const db = seedDb();
    addTarget(db, 'https://developer.okta.com/docs/reference/api/users/');
    db.close();

    const fetchMock = mock(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === 'https://developer.okta.com/docs/reference/api/users/') {
        return new Response('', { status: 301, headers: { Location: '/docs/api/openapi/okta-management/management/tag/User/' } });
      }
      if (url === 'https://developer.okta.com/docs/api/openapi/okta-management/management/tag/User/') {
        return new Response('', { status: 301, headers: { Location: '/docs/api/openapi/okta-management/management/tags/user/' } });
      }
      if (url === 'https://developer.okta.com/docs/api/openapi/okta-management/management/tags/user/') {
        return new Response(makeHtml('User API', 'Manage users via /api/v1/users.'), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await runCrawl();

    const calledUrls = fetchMock.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(calledUrls).toContain('https://developer.okta.com/docs/api/openapi/okta-management/management/tags/user/');

    const db2 = new DB(TEST_DB_PATH);
    // After redirect canonicalization, the node should be stored under the final canonical URL
    expect(db2.getNode('web:https://developer.okta.com/docs/api/openapi/okta-management/management/tags/user/')).not.toBeNull();
    db2.close();
  });

  test('handles 404 by removing target', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/gone-page');
    db.close();

    globalThis.fetch = mock(async () => new Response('Not Found', { status: 404 })) as unknown as typeof fetch;

    await runCrawl();

    // Target should be removed
    const db2 = new DB(TEST_DB_PATH);
    const targets = db2.queryAll<{ url: string }>(`SELECT url FROM crawl_targets WHERE url = ?`, [
      'https://help.okta.com/oie/gone-page',
    ]);
    expect(targets.length).toBe(0);
    db2.close();
  });

  test('handles 500 without removing target', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/error-page');
    db.close();

    globalThis.fetch = mock(async () => new Response('Server Error', { status: 500 })) as unknown as typeof fetch;

    await runCrawl();

    // Target should still exist (transient error)
    const db2 = new DB(TEST_DB_PATH);
    const targets = db2.queryAll<{ url: string }>(`SELECT url FROM crawl_targets WHERE url = ?`, [
      'https://help.okta.com/oie/error-page',
    ]);
    expect(targets.length).toBe(1);
    db2.close();
  });

  test('handles fetch timeout gracefully', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/slow-page');
    db.close();

    globalThis.fetch = mock(async () => {
      throw new DOMException('The operation was aborted', 'AbortError');
    }) as unknown as typeof fetch;

    // Should not throw
    await runCrawl();

    const db2 = new DB(TEST_DB_PATH);
    const node = db2.getNode('web:https://help.okta.com/oie/slow-page');
    expect(node).toBeNull();
    db2.close();
  });

  test('handles generic fetch error gracefully', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/network-error');
    db.close();

    globalThis.fetch = mock(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;

    await runCrawl();

    const db2 = new DB(TEST_DB_PATH);
    const node = db2.getNode('web:https://help.okta.com/oie/network-error');
    expect(node).toBeNull();
    db2.close();
  });

  test('skips JS-rendered tiny content', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/spa-page');
    db.close();

    globalThis.fetch = mock(async () => new Response('<html>tiny</html>', { status: 200 })) as unknown as typeof fetch;

    await runCrawl();

    const db2 = new DB(TEST_DB_PATH);
    const node = db2.getNode('web:https://help.okta.com/oie/spa-page');
    expect(node).toBeNull();
    db2.close();
  });

  test('skips URLs not in allowed domains', async () => {
    const db = seedDb();
    addTarget(db, 'https://evil.com/bad-page');
    db.close();

    const fetchMock = mock(async (url: string | URL | Request) => new Response('OK', { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await runCrawl();

    // fetch may be called by resolveModels() for LLM server, but NOT for evil.com
    const calledUrls = fetchMock.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(calledUrls.some((u: string) => u.includes('evil.com'))).toBe(false);
  });

  test('extracts edges from markdown containing API paths', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/api-doc');
    // Seed an endpoint node so extractEdgesFromMarkdown can match
    db.upsertNode({
      id: 'endpoint:GET /api/v1/users',
      type: 'endpoint',
      name: 'GET /api/v1/users',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });
    db.close();

    const html = makeHtml('Users API', 'Use the /api/v1/users endpoint to list users.');
    globalThis.fetch = mock(async () => new Response(html, { status: 200 })) as unknown as typeof fetch;

    await runCrawl();

    const db2 = new DB(TEST_DB_PATH);
    const edges = db2.queryAll<{ from_id: string; to_id: string; relationship: string }>(
      `SELECT from_id, to_id, relationship FROM edges WHERE to_id = ?`,
      ['web:https://help.okta.com/oie/api-doc']
    );
    expect(edges.length).toBeGreaterThan(0);
    expect(edges[0]!.relationship).toBe('DOCUMENTED_BY');
    db2.close();
  });

  test('discovers and auto-promotes new links', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/links-page');
    db.close();

    const html = makeHtml(
      'Links Page',
      '<a href="https://help.okta.com/oie/new-page">New</a> <a href="https://support.okta.com/help/article">Support</a>'
    );
    globalThis.fetch = mock(async () => new Response(html, { status: 200 })) as unknown as typeof fetch;

    await runCrawl();

    const db2 = new DB(TEST_DB_PATH);
    const targets = db2.queryAll<{ url: string }>(`SELECT url FROM crawl_targets`);
    const urls = targets.map((t: { url: string }) => t.url);
    expect(urls).toContain('https://help.okta.com/oie/new-page');
    expect(urls).toContain('https://support.okta.com/help/article');
    db2.close();
  });

  test('runs with no targets without error', async () => {
    const db = seedDb();
    db.close();

    await runCrawl();
    // Should complete without throwing
  });

  test('writes sync_log entry', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/log-test');
    db.close();

    const html = makeHtml('Log Test');
    globalThis.fetch = mock(async () => new Response(html, { status: 200 })) as unknown as typeof fetch;

    await runCrawl();

    const db2 = new DB(TEST_DB_PATH);
    const logs = db2.queryAll<{ type: string }>(`SELECT type FROM sync_log WHERE type = 'crawl'`);
    expect(logs.length).toBeGreaterThan(0);
    db2.close();
  });

  test('crawl lock file is cleaned up after successful run', async () => {
    const db = seedDb();
    addTarget(db, 'https://help.okta.com/oie/lock-cleanup-test');
    db.close();

    const html = makeHtml('Lock Cleanup');
    globalThis.fetch = mock(async () => new Response(html, { status: 200 })) as unknown as typeof fetch;

    await runCrawl();

    // Lock file should not exist after successful crawl
    expect(existsSync(CRAWL_LOCK_PATH)).toBe(false);
  });
});
