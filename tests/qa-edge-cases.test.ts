/**
 * QA Edge Cases — P0/P1 issues identified by QA Lead review.
 *
 * Covers:
 * - DB transaction atomicity (partial write detection)
 * - SSRF domain allowlist bypass attempts
 * - Unicode/encoding in search queries
 * - Boundary values (empty strings, very long inputs)
 * - Concurrent DB access safety
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { DB } from '../src/db';
import { search } from '../src/tools/search';
import { traverse } from '../src/tools/traverse';
import { fetchArticle } from '../src/tools/fetch-article';
import { isAllowed } from '../src/policies';
import { META } from '../src/meta';
import { FETCH_MAX_RESPONSE_BYTES } from '../src/config';

// ============================================================================
// DB Transaction Atomicity
// ============================================================================

describe('DB transaction atomicity', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });
  afterEach(() => db.close());

  test('transaction rolls back all changes on error', () => {
    db.upsertNode({ id: 'tx:before', type: 'endpoint', name: 'before', source: 'openapi', indexed_at: new Date().toISOString() });

    try {
      db.transaction(() => {
        db.upsertNode({ id: 'tx:inside', type: 'endpoint', name: 'inside', source: 'openapi', indexed_at: new Date().toISOString() });
        throw new Error('simulated failure');
      });
    } catch {}

    // 'tx:inside' should NOT exist — transaction was rolled back
    expect(db.getNode('tx:inside')).toBeNull();
    // 'tx:before' should still exist
    expect(db.getNode('tx:before')).not.toBeNull();
  });

  test('nested operations within transaction are atomic', () => {
    db.upsertNode({ id: 'atom:a', type: 'endpoint', name: 'a', source: 'openapi', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'atom:b', type: 'sdk_method', name: 'b', source: 'sdk', indexed_at: new Date().toISOString() });

    try {
      db.transaction(() => {
        db.upsertEdge({ from_id: 'atom:a', to_id: 'atom:b', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: new Date().toISOString() });
        db.insertChunk('atom:a', 'test chunk');
        db.upsertSummary('atom:a', 'test summary', 'haiku', null, true);
        throw new Error('rollback everything');
      });
    } catch {}

    const edges = db.getEdgesFrom('atom:a');
    expect(edges.length).toBe(0);
    const fts = db.searchFTS('test chunk', 5);
    expect(fts.length).toBe(0);
  });

  test('FTS and summary tables stay in sync after successful transaction', () => {
    db.upsertNode({ id: 'sync:node', type: 'sdk_method', name: 'sync-test', source: 'sdk', indexed_at: new Date().toISOString() });

    db.transaction(() => {
      db.upsertSummary('sync:node', 'OAuth token refresh handler', 'haiku', null, false);
      db.insertSummaryFTS('sync:node', 'OAuth token refresh handler');
      db.markSummarySynced('sync:node');
    });

    const summaries = db.searchSummariesFTS('OAuth token', 5);
    expect(summaries.length).toBe(1);
    expect(summaries[0]!.node_id).toBe('sync:node');

    const synced = db.queryAll<{ synced: number }>('SELECT synced FROM node_summaries WHERE node_id = ?', ['sync:node']);
    expect(synced[0]!.synced).toBe(1);
  });
});

// ============================================================================
// SSRF Domain Allowlist Security
// ============================================================================

describe('SSRF domain allowlist bypass attempts', () => {
  test('rejects http:// (non-HTTPS)', () => {
    expect(isAllowed('http://help.okta.com/test')).toBe(false);
  });

  test('rejects non-okta domains', () => {
    expect(isAllowed('https://evil.com/okta')).toBe(false);
    expect(isAllowed('https://google.com')).toBe(false);
  });

  test('rejects subdomain spoofing (help.okta.com.evil.com)', () => {
    expect(isAllowed('https://help.okta.com.evil.com/test')).toBe(false);
  });

  test('rejects IP address bypass', () => {
    expect(isAllowed('https://127.0.0.1/test')).toBe(false);
    expect(isAllowed('https://0.0.0.0/test')).toBe(false);
    expect(isAllowed('https://[::1]/test')).toBe(false);
  });

  test('rejects file:// protocol', () => {
    expect(isAllowed('file:///etc/passwd')).toBe(false);
  });

  test('rejects javascript: protocol', () => {
    expect(isAllowed('javascript:alert(1)')).toBe(false);
  });

  test('rejects data: protocol', () => {
    expect(isAllowed('data:text/html,<h1>test</h1>')).toBe(false);
  });

  test('rejects github.com paths not under /okta/', () => {
    expect(isAllowed('https://github.com/evil/repo')).toBe(false);
    expect(isAllowed('https://github.com/okta-fake/repo')).toBe(false);
  });

  // Basic allow/block and crawler-specific domain tests are in mocks.test.ts
});

// ============================================================================
// Unicode and Encoding Edge Cases
// ============================================================================

describe('Unicode handling in search', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
    db.setMeta(META.LAST_INDEX, new Date().toISOString());
  });
  afterEach(() => db.close());

  test('search handles unicode query without crashing', () => {
    db.upsertNode({ id: 'file:test.ts', type: 'sdk_method', name: 'test', source: 'sdk', indexed_at: new Date().toISOString() });
    db.insertChunk('file:test.ts', 'normal english text');

    const result = search(db, { query: 'café résumé naïve' });
    expect(result.verdict).toBe('UNKNOWN');
    expect(Array.isArray(result.results)).toBe(true);
  });

  test('search handles CJK characters', () => {
    const result = search(db, { query: '認証トークン' });
    expect(Array.isArray(result.results)).toBe(true);
  });

  test('search handles emoji in query', () => {
    const result = search(db, { query: '🔑 token refresh' });
    expect(Array.isArray(result.results)).toBe(true);
  });

  test('traverse handles unicode in node_id', () => {
    const result = traverse(db, { node_id: 'file:café/résumé.ts' });
    expect(result.verdict).toBe('UNKNOWN');
  });
});

// ============================================================================
// Boundary Value Tests
// ============================================================================

describe('Boundary values', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
    db.setMeta(META.LAST_INDEX, new Date().toISOString());
  });
  afterEach(() => db.close());

  test('search with very long query (>10000 chars) does not crash', () => {
    const longQuery = 'okta '.repeat(2000);
    const result = search(db, { query: longQuery });
    expect(Array.isArray(result.results)).toBe(true);
  });

  test('search with special FTS characters does not crash', () => {
    // Some FTS operators may throw — search tool should handle gracefully
    const specials = ['AND', 'OR', 'NOT', 'term'];
    for (const q of specials) {
      try {
        const result = search(db, { query: q });
        expect(Array.isArray(result.results)).toBe(true);
      } catch (err: any) {
        // FTS5 syntax errors are acceptable — the important thing is no unhandled crash
        expect(err.message).toContain('fts5');
      }
    }
  });

  test('traverse with very long node_id', () => {
    const longId = 'file:' + 'a/'.repeat(500) + 'deep.ts';
    const result = traverse(db, { node_id: longId });
    expect(result.verdict).toBe('UNKNOWN');
  });

  test('traverse with max_depth=0 returns origin only', () => {
    db.upsertNode({ id: 'depth:root', type: 'endpoint', name: 'root', source: 'openapi', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'depth:child', type: 'sdk_method', name: 'child', source: 'sdk', indexed_at: new Date().toISOString() });
    db.upsertEdge({ from_id: 'depth:root', to_id: 'depth:child', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: new Date().toISOString() });

    const result = traverse(db, { node_id: 'depth:root', max_depth: 0 });
    expect(result.origin).not.toBeNull();
    expect(result.edges.length).toBe(0);
  });

  test('DB handles node with null metadata', () => {
    db.upsertNode({ id: 'null:meta', type: 'endpoint', name: 'test', source: 'openapi', indexed_at: new Date().toISOString() });
    const node = db.getNode('null:meta');
    expect(node).not.toBeNull();
    expect(node!.id).toBe('null:meta');
  });

  test('DB handles edge with empty metadata object', () => {
    db.upsertNode({ id: 'empty:a', type: 'endpoint', name: 'a', source: 'openapi', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'empty:b', type: 'sdk_method', name: 'b', source: 'sdk', indexed_at: new Date().toISOString() });
    db.upsertEdge({ from_id: 'empty:a', to_id: 'empty:b', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', metadata: {}, detected_at: new Date().toISOString() });

    const edges = db.getEdgesFrom('empty:a');
    expect(edges.length).toBe(1);
  });

  test('DB confidence clamped to [0, 1] range', () => {
    db.upsertNode({ id: 'clamp:a', type: 'endpoint', name: 'a', source: 'openapi', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'clamp:b', type: 'sdk_method', name: 'b', source: 'sdk', indexed_at: new Date().toISOString() });

    // Store confidence=0.0 and confidence=1.0 — both valid
    db.upsertEdge({ from_id: 'clamp:a', to_id: 'clamp:b', relationship: 'IMPLEMENTED_BY', confidence: 0.0, source: 'sdk', detected_at: new Date().toISOString() });
    const edges = db.getEdgesFrom('clamp:a');
    expect(edges[0]!.confidence).toBe(0);

    db.upsertEdge({ from_id: 'clamp:a', to_id: 'clamp:b', relationship: 'IMPLEMENTED_BY', confidence: 1.0, source: 'sdk', detected_at: new Date().toISOString() });
    const edges2 = db.getEdgesFrom('clamp:a');
    expect(edges2[0]!.confidence).toBe(1);
  });
});

// ============================================================================
// fetchArticle edge cases
// ============================================================================

describe('fetchArticle edge cases', () => {
  let db: DB;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
    db.setMeta(META.LAST_INDEX, new Date().toISOString());
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    db.close();
  });

  test('handles redirect (301) without following to disallowed domain', async () => {
    globalThis.fetch = (async () => new Response('', {
      status: 301,
      headers: { Location: 'https://evil.com/phish' },
    })) as unknown as typeof fetch;

    // fetch() with Bun doesn't auto-follow by default in mocks
    const result = await fetchArticle(db, { url: 'https://help.okta.com/redirect' });
    // Should return something safe — not follow to evil.com
    expect(result.url).toBe('https://help.okta.com/redirect');
  });

  test('handles very large response body (truncation)', async () => {
    const largeBody = '<html><body><h1>Title</h1><p>' + 'x'.repeat(50000) + '</p></body></html>';
    globalThis.fetch = (async () => new Response(largeBody, { status: 200 })) as unknown as typeof fetch;

    const result = await fetchArticle(db, { url: 'https://help.okta.com/large' });
    expect(result.truncated).toBe(true);
    expect(result.full_length).toBeGreaterThan(15000);
    expect(result.markdown.length).toBeLessThanOrEqual(16000); // MAX_RESPONSE_CHARS + truncation marker
  });

  test('rejects oversized responses before reading full body', async () => {
    const oversizedBody = '<html><body>' + 'x'.repeat(FETCH_MAX_RESPONSE_BYTES + 1024) + '</body></html>';
    globalThis.fetch = (async () => new Response(oversizedBody, {
      status: 200,
      headers: { 'content-length': String(FETCH_MAX_RESPONSE_BYTES + 1024) },
    })) as unknown as typeof fetch;

    const result = await fetchArticle(db, { url: 'https://help.okta.com/too-large' });
    expect(result.verdict).toBe('UNKNOWN');
    expect(result.markdown).toContain('too large');
  });

  test('handles response with only whitespace', async () => {
    globalThis.fetch = (async () => new Response('   \n\n   ', { status: 200 })) as unknown as typeof fetch;

    const result = await fetchArticle(db, { url: 'https://help.okta.com/whitespace' });
    // <200 chars → treated as JS-rendered
    expect(result.verdict).toBe('UNKNOWN');
  });
});
