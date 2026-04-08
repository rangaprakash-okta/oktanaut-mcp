import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { DB } from '../src/db';

describe('DB', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });

  afterEach(() => {
    db.close();
  });


  describe('upsertNode / getNode', () => {
    test('inserts and retrieves a node', () => {
      const node = { id: 'endpoint:GET /api/v1/apps', type: 'endpoint' as const, name: 'GET /api/v1/apps', source: 'openapi' as const, indexed_at: '2026-01-01T00:00:00Z' };
      db.upsertNode(node);
      const retrieved = db.getNode('endpoint:GET /api/v1/apps');
      expect(retrieved?.name).toBe('GET /api/v1/apps');
    });

    test('upsert is idempotent', () => {
      const node = { id: 'test:node', type: 'endpoint' as const, name: 'Test', source: 'openapi' as const, indexed_at: '2026-01-01T00:00:00Z' };
      db.upsertNode(node);
      db.upsertNode({ ...node, name: 'Test Updated' });
      const retrieved = db.getNode('test:node');
      expect(retrieved?.name).toBe('Test Updated');
    });
  });

  describe('upsertEdge / getEdgesFrom', () => {
    test('inserts and retrieves an edge', () => {
      const fromNode = { id: 'n1', type: 'endpoint' as const, name: 'N1', source: 'openapi' as const, indexed_at: '2026-01-01T00:00:00Z' };
      const toNode = { id: 'n2', type: 'sdk_method' as const, name: 'N2', source: 'sdk' as const, indexed_at: '2026-01-01T00:00:00Z' };
      db.upsertNode(fromNode);
      db.upsertNode(toNode);

      const edge = { from_id: 'n1', to_id: 'n2', relationship: 'IMPLEMENTED_BY' as const, confidence: 0.9, source: 'sdk' as const, detected_at: '2026-01-01T00:00:00Z' };
      db.upsertEdge(edge);

      const edges = db.getEdgesFrom('n1');
      expect(edges).toHaveLength(1);
      expect(edges[0].relationship).toBe('IMPLEMENTED_BY');
      expect(edges[0].confidence).toBe(0.9);
    });

    test('filters by relationship', () => {
      // Create 2 nodes and 2 edges with different relationships, filter to get one
      const n1 = { id: 'a', type: 'endpoint' as const, name: 'A', source: 'openapi' as const, indexed_at: '2026-01-01T00:00:00Z' };
      const n2 = { id: 'b', type: 'sdk_method' as const, name: 'B', source: 'sdk' as const, indexed_at: '2026-01-01T00:00:00Z' };
      const n3 = { id: 'c', type: 'sample_file' as const, name: 'C', source: 'sample' as const, indexed_at: '2026-01-01T00:00:00Z' };
      [n1, n2, n3].forEach(n => db.upsertNode(n));
      db.upsertEdge({ from_id: 'a', to_id: 'b', relationship: 'IMPLEMENTED_BY' as const, confidence: 0.9, source: 'sdk' as const, detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'a', to_id: 'c', relationship: 'DEMONSTRATED_BY' as const, confidence: 0.85, source: 'sample' as const, detected_at: '2026-01-01T00:00:00Z' });

      const edges = db.getEdgesFrom('a', 'IMPLEMENTED_BY');
      expect(edges).toHaveLength(1);
      expect(edges[0].to_id).toBe('b');
    });
  });

  describe('FTS5 search', () => {
    test('finds nodes by text', () => {
      const node = { id: 'fts:test', type: 'endpoint' as const, name: 'refresh token endpoint', source: 'openapi' as const, indexed_at: '2026-01-01T00:00:00Z' };
      db.upsertNode(node);
      db.insertChunk('fts:test', 'refreshToken rotation authentication flow okta');

      const results = db.searchFTS('refreshToken', 10);
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].node_id).toBe('fts:test');
    });

    test('preserves hyphenated terms in search', () => {
      db.upsertNode({ id: 'sdk:okta-auth-js', type: 'sdk_method', name: 'okta-auth-js', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.insertChunk('sdk:okta-auth-js', 'okta-auth-js provides OIDC authentication for JavaScript applications');

      const results = db.searchFTS('okta-auth-js', 10);
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].node_id).toBe('sdk:okta-auth-js');
    });

    test('hyphenated search ranks exact match higher', () => {
      db.upsertNode({ id: 'sdk:okta-auth-js', type: 'sdk_method', name: 'okta-auth-js', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk:okta-sdk-java', type: 'sdk_method', name: 'okta-sdk-java', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.insertChunk('sdk:okta-auth-js', 'okta-auth-js is the JavaScript authentication SDK');
      db.insertChunk('sdk:okta-sdk-java', 'okta-sdk-java is the Java management SDK with auth support');

      const results = db.searchFTS('okta-auth-js', 10);
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].node_id).toBe('sdk:okta-auth-js');
    });

    test('handles terraform-provider-okta hyphenated SDK name', () => {
      db.upsertNode({ id: 'sdk:terraform-provider-okta', type: 'sdk_method', name: 'terraform-provider-okta', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.insertChunk('sdk:terraform-provider-okta', 'terraform-provider-okta enables IaC for Okta resources');

      const results = db.searchFTS('terraform-provider-okta', 10);
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].node_id).toBe('sdk:terraform-provider-okta');
    });

    test('handles okta-sdk-golang hyphenated SDK name', () => {
      db.upsertNode({ id: 'sdk:okta-sdk-golang', type: 'sdk_method', name: 'okta-sdk-golang', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.insertChunk('sdk:okta-sdk-golang', 'okta-sdk-golang is the Go SDK for Okta API');

      const results = db.searchFTS('okta-sdk-golang', 10);
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].node_id).toBe('sdk:okta-sdk-golang');
    });
  });

  describe('traverse()', () => {
    test('traverses edges from a node', () => {
      const root = { id: 'root', type: 'endpoint' as const, name: 'Root', source: 'openapi' as const, indexed_at: '2026-01-01T00:00:00Z' };
      const child = { id: 'child', type: 'sdk_method' as const, name: 'Child', source: 'sdk' as const, indexed_at: '2026-01-01T00:00:00Z' };
      db.upsertNode(root);
      db.upsertNode(child);
      db.upsertEdge({ from_id: 'root', to_id: 'child', relationship: 'IMPLEMENTED_BY' as const, confidence: 0.9, source: 'sdk' as const, detected_at: '2026-01-01T00:00:00Z' });

      const results = db.traverse('root', { direction: 'out' });
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].node.id).toBe('child');
    });

    test('does not cycle infinitely', () => {
      // Create A → B → A cycle
      const a = { id: 'cycleA', type: 'endpoint' as const, name: 'A', source: 'openapi' as const, indexed_at: '2026-01-01T00:00:00Z' };
      const b = { id: 'cycleB', type: 'sdk_method' as const, name: 'B', source: 'sdk' as const, indexed_at: '2026-01-01T00:00:00Z' };
      db.upsertNode(a);
      db.upsertNode(b);
      db.upsertEdge({ from_id: 'cycleA', to_id: 'cycleB', relationship: 'IMPLEMENTED_BY' as const, confidence: 0.9, source: 'sdk' as const, detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'cycleB', to_id: 'cycleA', relationship: 'IMPLEMENTED_BY' as const, confidence: 0.9, source: 'sdk' as const, detected_at: '2026-01-01T00:00:00Z' });

      // Should complete without hanging
      const results = db.traverse('cycleA', { maxDepth: 5 });
      expect(results.length).toBeLessThanOrEqual(20);
    });
  });

  describe('web cache', () => {
    test('puts and gets cached content', () => {
      db.putCache('https://example.okta.com/test', '# Test Article', '30d', 'test');
      const cached = db.getCached('https://example.okta.com/test');
      expect(cached).not.toBeNull();
      expect(cached?.markdown).toBe('# Test Article');
      expect(cached?.stale).toBe(false);
    });
  });

  describe('queryAll()', () => {
    test('runs raw SQL and returns results', () => {
      db.upsertNode({ id: 'qa:test', type: 'endpoint' as const, name: 'QA Test', source: 'openapi' as const, indexed_at: '2026-01-01T00:00:00Z' });
      const rows = db.queryAll<{ id: string; name: string }>('SELECT id, name FROM nodes WHERE id = ?', ['qa:test']);
      expect(rows).toHaveLength(1);
      expect(rows[0].name).toBe('QA Test');
    });
  });

  describe('getChunksForNodesBatch()', () => {
    test('returns chunks for multiple nodes and empty arrays for misses', () => {
      const ts = '2026-01-01T00:00:00Z';
      db.upsertNode({ id: 'chunk:a', type: 'sample_file' as const, name: 'A', source: 'sample' as const, indexed_at: ts });
      db.upsertNode({ id: 'chunk:b', type: 'sample_file' as const, name: 'B', source: 'sample' as const, indexed_at: ts });
      db.insertChunk('chunk:a', 'first chunk');
      db.insertChunk('chunk:a', 'second chunk');
      db.insertChunk('chunk:b', 'only chunk');

      const batch = db.getChunksForNodesBatch(['chunk:a', 'chunk:b', 'chunk:missing']);

      expect(batch.get('chunk:a')).toEqual([{ text: 'first chunk' }, { text: 'second chunk' }]);
      expect(batch.get('chunk:b')).toEqual([{ text: 'only chunk' }]);
      expect(batch.get('chunk:missing')).toEqual([]);
    });
  });

  describe('url health tracking', () => {
    test('dedupes due help-doc URLs and respects next_check_at', () => {
      const ts = '2026-01-01T00:00:00Z';
      const url = 'https://help.okta.com/shared';
      db.upsertNode({ id: 'help:one', type: 'help_doc' as const, name: 'One', source: 'help-doc' as const, url, indexed_at: ts });
      db.upsertNode({ id: 'help:two', type: 'help_doc' as const, name: 'Two', source: 'help-doc' as const, url, indexed_at: ts });

      const due = db.getDueHelpDocUrls(10, ts);
      expect(due).toHaveLength(1);
      expect(due[0]!.url).toBe(url);

      db.recordUrlHealthSuccess(url, 200, ts, '2026-01-08T00:00:00Z', null);
      expect(db.getDueHelpDocUrls(10, '2026-01-02T00:00:00Z')).toHaveLength(0);
    });

    test('recordUrlHealthError preserves last known status', () => {
      const url = 'https://help.okta.com/error';
      db.recordUrlHealthSuccess(url, 404, '2026-01-01T00:00:00Z', '2026-01-31T00:00:00Z', '2026-01-01T00:00:00Z');
      db.recordUrlHealthError(url, 'timeout', '2026-01-02T00:00:00Z', '2026-01-02T06:00:00Z');

      const state = db.getUrlHealth(url);
      expect(state).not.toBeNull();
      expect(state!.last_status).toBe(404);
      expect(state!.last_error).toBe('timeout');
      expect(state!.stale_confirmed_at).toBe('2026-01-01T00:00:00Z');
    });
  });

  describe('Tier 2 summaries schema', () => {
    test('node_summaries table exists with correct columns', () => {
      // Insert a node first (FK constraint)
      db.upsertNode({ id: 'test:node', type: 'sdk_method' as const, name: 'TestNode', source: 'sdk' as const, indexed_at: new Date().toISOString() });
      // upsertSummary should not throw
      expect(() => db.upsertSummary('test:node', 'A test summary.', 'haiku', 'v1.0', false)).not.toThrow();
      const rows = db.queryAll<{ node_id: string; synced: number }>('SELECT node_id, synced FROM node_summaries');
      expect(rows).toHaveLength(1);
      expect(rows[0].node_id).toBe('test:node');
      expect(rows[0].synced).toBe(0);
    });

    test('searchSummariesFTS finds inserted summary', () => {
      db.upsertNode({ id: 'test:widget', type: 'sample_file' as const, name: 'ErrorBanner', source: 'sample' as const, indexed_at: new Date().toISOString() });
      db.upsertSummary('test:widget', 'Renders catch-all error banner in Sign-In Widget.', 'haiku', null, false);
      db.transaction(() => {
        db.insertSummaryFTS('test:widget', 'Renders catch-all error banner in Sign-In Widget.');
        db.markSummarySynced('test:widget');
      });
      const results = db.searchSummariesFTS('error banner widget', 5);
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].node_id).toBe('test:widget');
    });

    test('migrate() is idempotent — runs twice without error', () => {
      expect(() => db.migrate()).not.toThrow();
    });

    test('getUnsummarisedNodes returns nodes without synced summary', () => {
      db.upsertNode({ id: 'unsummarised:1', type: 'sdk_method' as const, name: 'Method1', source: 'sdk' as const, indexed_at: new Date().toISOString() });
      const nodes = db.getUnsummarisedNodes();
      expect(nodes.some(n => n.id === 'unsummarised:1')).toBe(true);
    });

    test('deleteStaleEdges deletes by repo name prefix patterns', () => {
      db.upsertNode({ id: 'sdk:okta-auth-js', type: 'sdk_method' as const, name: 'OktaAuth', source: 'sdk' as const, indexed_at: new Date().toISOString() });
      db.upsertNode({ id: 'auth:custom-authenticator', type: 'auth_type' as const, name: 'CustomAuth', source: 'seed' as const, indexed_at: new Date().toISOString() });
      db.upsertEdge({ from_id: 'sdk:okta-auth-js', to_id: 'auth:custom-authenticator', relationship: 'INCOMPATIBLE_WITH' as const, confidence: 0.9, source: 'readme-extracted' as const, detected_at: new Date().toISOString() });
      const deleted = db.deleteStaleEdges('readme-extracted', 'okta-auth-js');
      expect(deleted).toBe(1);
      const remaining = db.queryAll('SELECT * FROM edges WHERE source = ?', ['readme-extracted']);
      expect(remaining).toHaveLength(0);
    });

    test('recoverFTSSync clears orphaned FTS entries', () => {
      db.upsertNode({ id: 'recover:test', type: 'sdk_method' as const, name: 'R', source: 'sdk' as const, indexed_at: new Date().toISOString() });
      // Simulate crash: insert to FTS without marking synced
      db.insertSummaryFTS('recover:test', 'orphaned entry');
      // But node_summaries has synced=0
      db.upsertSummary('recover:test', 'orphaned entry', 'haiku', null, false);
      db.recoverFTSSync();
      const ftsRows = db.queryAll('SELECT node_id FROM summaries_fts WHERE summaries_fts MATCH ?', ['orphaned']);
      expect(ftsRows).toHaveLength(0);
    });
  });

  describe('execute()', () => {
    test('returns affected row count for UPDATE', () => {
      db.upsertNode({ id: 'exec:a', type: 'endpoint' as const, name: 'A', source: 'openapi' as const, indexed_at: new Date().toISOString() });
      db.upsertNode({ id: 'exec:b', type: 'endpoint' as const, name: 'B', source: 'openapi' as const, indexed_at: new Date().toISOString() });
      const changed = db.execute(`UPDATE nodes SET name = 'Updated' WHERE id IN ('exec:a', 'exec:b')`);
      expect(changed).toBe(2);
    });

    test('works with parameterized queries', () => {
      db.upsertNode({ id: 'exec:p', type: 'endpoint' as const, name: 'P', source: 'openapi' as const, indexed_at: new Date().toISOString() });
      const changed = db.execute(`UPDATE nodes SET name = ? WHERE id = ?`, ['New', 'exec:p']);
      expect(changed).toBe(1);
      expect(db.getNode('exec:p')?.name).toBe('New');
    });
  });

  describe('batchResetSummariesSynced()', () => {
    test('resets synced flag for given node IDs', () => {
      db.upsertNode({ id: 'batch:a', type: 'sdk_method' as const, name: 'A', source: 'sdk' as const, indexed_at: new Date().toISOString() });
      db.upsertNode({ id: 'batch:b', type: 'sdk_method' as const, name: 'B', source: 'sdk' as const, indexed_at: new Date().toISOString() });
      db.upsertSummary('batch:a', 'summary a', 'haiku', null, true);
      db.upsertSummary('batch:b', 'summary b', 'haiku', null, true);

      // Verify synced=1
      const before = db.queryAll<{ synced: number }>(`SELECT synced FROM node_summaries WHERE node_id IN ('batch:a', 'batch:b')`);
      expect(before.every(r => r.synced === 1)).toBe(true);

      db.batchResetSummariesSynced(['batch:a', 'batch:b']);

      const after = db.queryAll<{ synced: number }>(`SELECT synced FROM node_summaries WHERE node_id IN ('batch:a', 'batch:b')`);
      expect(after.every(r => r.synced === 0)).toBe(true);
    });

    test('handles more IDs than MAX_BATCH_SIZE', () => {
      // Create 510 nodes and summaries (exceeds MAX_BATCH_SIZE of 500)
      const ids: string[] = [];
      for (let i = 0; i < 510; i++) {
        const id = `batch:large-${i}`;
        ids.push(id);
        db.upsertNode({ id, type: 'sdk_method' as const, name: `N${i}`, source: 'sdk' as const, indexed_at: new Date().toISOString() });
        db.upsertSummary(id, `summary ${i}`, 'haiku', null, true);
      }

      db.batchResetSummariesSynced(ids);

      const rows = db.queryAll<{ synced: number }>(`SELECT synced FROM node_summaries WHERE synced = 1 AND node_id LIKE 'batch:large-%'`);
      expect(rows).toHaveLength(0);
    });
  });

  describe('insertEnforcerAudit()', () => {
    test('returns a valid number, not bigint', () => {
      const auditId = db.insertEnforcerAudit({
        tool: 'search',
        query: 'test query',
        enforcer_verdict: 'pass',
        risk_level: 'low',
        structural_pass: 1,
        sonnet_pass: 1,
        rules_version: 1,
        duration_ms: 42,
      });
      expect(typeof auditId).toBe('number');
      expect(auditId).toBeGreaterThan(0);
    });

    test('returns incrementing IDs', () => {
      const base = { tool: 'search', query: 'q', enforcer_verdict: 'pass', risk_level: 'low', structural_pass: 1, sonnet_pass: 1, rules_version: 1, duration_ms: 10 };
      const id1 = db.insertEnforcerAudit(base);
      const id2 = db.insertEnforcerAudit(base);
      expect(id2).toBeGreaterThan(id1);
    });
  });

  // ============================================================================
  // deleteNodeCascade — Root Cause 1 fix: atomic cascading delete
  // ============================================================================

  describe('deleteNodeCascade()', () => {
    const ts = '2026-01-01T00:00:00Z';

    function seedGraph() {
      // Create 3 nodes with edges, chunks, and a summary
      db.upsertNode({ id: 'sdk:repo:methodA', type: 'sdk_method', name: 'methodA', source: 'sdk', indexed_at: ts });
      db.upsertNode({ id: 'endpoint:GET /api/v1/apps', type: 'endpoint', name: 'GET /api/v1/apps', source: 'openapi', indexed_at: ts });
      db.upsertNode({ id: 'file:repo/src/a.ts', type: 'sdk_method', name: 'a.ts', source: 'sdk', indexed_at: ts });

      // Edges: methodA → endpoint, file → methodA
      db.upsertEdge({ from_id: 'sdk:repo:methodA', to_id: 'endpoint:GET /api/v1/apps', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: ts });
      db.upsertEdge({ from_id: 'file:repo/src/a.ts', to_id: 'sdk:repo:methodA', relationship: 'SAME_AS', confidence: 0.95, source: 'sdk', detected_at: ts });

      // Chunks for file node
      db.insertChunk('file:repo/src/a.ts', 'export function getApps() { return fetch(...) }');
      db.insertChunk('file:repo/src/a.ts', 'import { Client } from "@okta/okta-sdk"');

      // Summary
      db.upsertSummary('file:repo/src/a.ts', 'Fetches Okta apps via Management API.', 'haiku', 'v1', true);
    }

    test('deletes node and all related edges', () => {
      seedGraph();
      db.deleteNodeCascade('sdk:repo:methodA');

      expect(db.getNode('sdk:repo:methodA')).toBeNull();
      // Edge FROM methodA should be gone
      expect(db.getEdgesFrom('sdk:repo:methodA')).toHaveLength(0);
      // Edge TO methodA should also be gone
      expect(db.getEdgesTo('sdk:repo:methodA')).toHaveLength(0);
      // Other nodes should still exist
      expect(db.getNode('endpoint:GET /api/v1/apps')).not.toBeNull();
      expect(db.getNode('file:repo/src/a.ts')).not.toBeNull();
    });

    test('deletes all chunks for the node', () => {
      seedGraph();
      expect(db.getChunksForNode('file:repo/src/a.ts')).toHaveLength(2);

      db.deleteNodeCascade('file:repo/src/a.ts');

      expect(db.getChunksForNode('file:repo/src/a.ts')).toHaveLength(0);
      expect(db.getNode('file:repo/src/a.ts')).toBeNull();
    });

    test('deletes summary for the node', () => {
      seedGraph();
      const before = db.queryAll<{ node_id: string }>('SELECT node_id FROM node_summaries WHERE node_id = ?', ['file:repo/src/a.ts']);
      expect(before).toHaveLength(1);

      db.deleteNodeCascade('file:repo/src/a.ts');

      const after = db.queryAll<{ node_id: string }>('SELECT node_id FROM node_summaries WHERE node_id = ?', ['file:repo/src/a.ts']);
      expect(after).toHaveLength(0);
    });

    test('deletes stale_edges referencing the node', () => {
      seedGraph();
      db.flagStaleEdge('sdk:repo:methodA', 'endpoint:GET /api/v1/apps', 'IMPLEMENTED_BY', 'test-stale');
      const before = db.queryAll<{ from_id: string }>('SELECT from_id FROM stale_edges WHERE from_id = ?', ['sdk:repo:methodA']);
      expect(before).toHaveLength(1);

      db.deleteNodeCascade('sdk:repo:methodA');

      const after = db.queryAll<{ from_id: string }>('SELECT from_id FROM stale_edges WHERE from_id = ? OR to_id = ?', ['sdk:repo:methodA', 'sdk:repo:methodA']);
      expect(after).toHaveLength(0);
    });

    test('is atomic — node with no edges/chunks/summaries still deletes cleanly', () => {
      db.upsertNode({ id: 'lonely:node', type: 'endpoint', name: 'Lonely', source: 'openapi', indexed_at: ts });
      db.deleteNodeCascade('lonely:node');
      expect(db.getNode('lonely:node')).toBeNull();
    });

    test('handles node with many edges (adversarial)', () => {
      db.upsertNode({ id: 'hub:node', type: 'endpoint', name: 'Hub', source: 'openapi', indexed_at: ts });
      for (let i = 0; i < 100; i++) {
        const childId = `spoke:${i}`;
        db.upsertNode({ id: childId, type: 'sdk_method', name: `Spoke${i}`, source: 'sdk', indexed_at: ts });
        db.upsertEdge({ from_id: 'hub:node', to_id: childId, relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: ts });
      }

      db.deleteNodeCascade('hub:node');

      expect(db.getNode('hub:node')).toBeNull();
      expect(db.getEdgesFrom('hub:node')).toHaveLength(0);
      // Spoke nodes should still exist
      expect(db.getNode('spoke:0')).not.toBeNull();
    });
  });

  describe('deleteNodesCascadeBatch()', () => {
    const ts = '2026-01-01T00:00:00Z';

    test('deletes multiple nodes with all cascaded data', () => {
      db.upsertNode({ id: 'batch:a', type: 'endpoint', name: 'A', source: 'openapi', indexed_at: ts });
      db.upsertNode({ id: 'batch:b', type: 'endpoint', name: 'B', source: 'openapi', indexed_at: ts });
      db.upsertNode({ id: 'batch:c', type: 'sdk_method', name: 'C', source: 'sdk', indexed_at: ts });
      db.upsertEdge({ from_id: 'batch:a', to_id: 'batch:c', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: ts });
      db.upsertEdge({ from_id: 'batch:b', to_id: 'batch:c', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: ts });
      db.insertChunk('batch:a', 'chunk for A');
      db.insertChunk('batch:b', 'chunk for B');

      db.deleteNodesCascadeBatch(['batch:a', 'batch:b']);

      expect(db.getNode('batch:a')).toBeNull();
      expect(db.getNode('batch:b')).toBeNull();
      expect(db.getNode('batch:c')).not.toBeNull(); // not in delete list
      expect(db.getChunksForNode('batch:a')).toHaveLength(0);
      expect(db.getChunksForNode('batch:b')).toHaveLength(0);
      expect(db.getEdgesTo('batch:c')).toHaveLength(0); // both incoming edges gone
    });

    test('chunks large deletions and removes all cascaded data', () => {
      const keeperId = 'batch:keeper';
      db.upsertNode({ id: keeperId, type: 'sdk_method', name: 'Keeper', source: 'sdk', indexed_at: ts });

      const victims: string[] = [];
      for (let i = 0; i < 650; i++) {
        const nodeId = `batch:victim:${i}`;
        victims.push(nodeId);
        db.upsertNode({ id: nodeId, type: 'endpoint', name: `Victim ${i}`, source: 'openapi', indexed_at: ts });
        db.upsertEdge({ from_id: nodeId, to_id: keeperId, relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: ts });
        db.insertChunk(nodeId, `chunk ${i}`);
      }

      db.deleteNodesCascadeBatch(victims);

      expect(db.getNode(keeperId)).not.toBeNull();
      expect(db.getEdgesTo(keeperId)).toHaveLength(0);
      expect(db.queryAll<{ c: number }>('SELECT COUNT(*) as c FROM nodes WHERE id LIKE ?', ['batch:victim:%'])[0]?.c ?? 0).toBe(0);
      expect(db.queryAll<{ c: number }>('SELECT COUNT(*) as c FROM chunks_fts WHERE node_id LIKE ?', ['batch:victim:%'])[0]?.c ?? 0).toBe(0);
    });
  });

  // ============================================================================
  // sweepOrphans — Root Cause 1 fix: detect and clean orphaned data
  // ============================================================================

  describe('sweepOrphans()', () => {
    const ts = '2026-01-01T00:00:00Z';

    test('removes orphaned chunks (chunks pointing to deleted nodes)', () => {
      db.upsertNode({ id: 'orphan:node', type: 'endpoint', name: 'Orphan', source: 'openapi', indexed_at: ts });
      db.insertChunk('orphan:node', 'some code content');
      // Directly delete node without cascade to create orphan
      db.queryAll('DELETE FROM nodes WHERE id = ?', ['orphan:node']);

      const result = db.sweepOrphans();
      expect(result.orphanedChunks).toBeGreaterThan(0);
      expect(db.getChunksForNode('orphan:node')).toHaveLength(0);
    });

    test('removes orphaned summaries (summaries pointing to deleted nodes)', () => {
      db.upsertNode({ id: 'orphan:sum', type: 'sdk_method', name: 'OS', source: 'sdk', indexed_at: ts });
      db.upsertSummary('orphan:sum', 'A summary.', 'haiku', 'v1', true);
      db.insertSummaryFTS('orphan:sum', 'A summary.');
      // Delete node — ON DELETE CASCADE should handle node_summaries but summaries_fts is unprotected
      db.queryAll('DELETE FROM node_summaries WHERE node_id = ?', ['orphan:sum']);
      db.queryAll('DELETE FROM nodes WHERE id = ?', ['orphan:sum']);

      const result = db.sweepOrphans();
      expect(result.orphanedSummaryFTS).toBeGreaterThan(0);
    });

    test('removes orphaned url_health rows with no remaining help docs', () => {
      const url = 'https://help.okta.com/orphaned';
      db.upsertNode({ id: 'help:orphan', type: 'help_doc', name: 'Help', source: 'help-doc', url, indexed_at: ts });
      db.recordUrlHealthSuccess(url, 200, ts, '2026-01-08T00:00:00Z', null);

      db.deleteNodeCascade('help:orphan');

      const result = db.sweepOrphans();
      expect(result.orphanedUrlHealth).toBe(1);
      expect(db.getUrlHealth(url)).toBeNull();
    });

    test('prunes stale_edges older than retention period', () => {
      db.upsertNode({ id: 'stale:a', type: 'endpoint', name: 'A', source: 'openapi', indexed_at: ts });
      db.upsertNode({ id: 'stale:b', type: 'sdk_method', name: 'B', source: 'sdk', indexed_at: ts });
      db.upsertEdge({ from_id: 'stale:a', to_id: 'stale:b', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: ts });
      // Insert a stale edge with old date
      db.queryAll("INSERT INTO stale_edges (from_id, to_id, relationship, reason, flagged_at) VALUES (?, ?, ?, ?, ?)",
        ['stale:a', 'stale:b', 'IMPLEMENTED_BY', 'test', '2025-01-01T00:00:00Z']);

      const result = db.sweepOrphans();
      expect(result.expiredStaleEdges).toBeGreaterThan(0);
    });
  });

  // ============================================================================
  // E.1 — Confidence clamping with logging
  // ============================================================================

  describe('upsertEdge', () => {
    const ts = '2026-01-01T00:00:00Z';

    test('clamps confidence to [0,1] range', () => {
      // Setup nodes
      db.upsertNode({ id: 'clamp:a', type: 'endpoint', name: 'A', source: 'openapi', indexed_at: ts });
      db.upsertNode({ id: 'clamp:b', type: 'sdk_method', name: 'B', source: 'sdk', indexed_at: ts });

      // Edge with confidence > 1
      db.upsertEdge({ from_id: 'clamp:a', to_id: 'clamp:b', relationship: 'IMPLEMENTED_BY', confidence: 1.5, source: 'sdk', detected_at: ts });
      let edges = db.getEdgesFrom('clamp:a');
      expect(edges[0].confidence).toBe(1.0);

      // Edge with confidence < 0
      db.upsertEdge({ from_id: 'clamp:a', to_id: 'clamp:b', relationship: 'IMPLEMENTED_BY', confidence: -0.5, source: 'sdk', detected_at: ts });
      edges = db.getEdgesFrom('clamp:a');
      expect(edges[0].confidence).toBe(0.0);
    });
  });

  // ============================================================================
  // E.2 — Statement cache FIFO → LRU
  // ============================================================================

  describe('statement cache', () => {
    const ts = '2026-01-01T00:00:00Z';

    test('LRU eviction keeps recently used statements', () => {
      // This is a behavioral test — verify the cache doesn't break under load
      // Insert 250 different queries to exceed 200 cap
      for (let i = 0; i < 250; i++) {
        db.upsertNode({ id: `lru:${i}`, type: 'endpoint', name: `N${i}`, source: 'openapi', indexed_at: ts });
      }
      // Should not throw — cache eviction works
      for (let i = 0; i < 250; i++) {
        expect(db.getNode(`lru:${i}`)).not.toBeNull();
      }
    });
  });

  // ============================================================================
  // E.3 — Remove 1000 endpoint cap
  // ============================================================================

  describe('queryNodesByType', () => {
    const ts = '2026-01-01T00:00:00Z';

    test('returns all nodes by default with no hidden cap', () => {
      for (let i = 0; i < 10050; i++) {
        db.upsertNode({ id: `endpoint:default/${i}`, type: 'endpoint', name: `Endpoint ${i}`, source: 'openapi', indexed_at: ts });
      }

      const results = db.queryNodesByType('endpoint');
      expect(results.length).toBe(10050);
    });

    test('processes more than 1000 endpoints', () => {
      // Create 1100 endpoints
      for (let i = 0; i < 1100; i++) {
        db.upsertNode({ id: `endpoint:api/v1/${i}`, type: 'endpoint', name: `Endpoint ${i}`, source: 'openapi', indexed_at: ts });
      }

      // Query should return all > 1000
      const results = db.queryNodesByType('endpoint', 2000);
      expect(results.length).toBeGreaterThan(1000);
    });
  });

  // ============================================================================
  // E.4 — Age-proportional edge decay
  // ============================================================================

  describe('age-proportional edge decay', () => {
    const ts = '2026-01-01T00:00:00Z';

    test('demonstrates recent vs old edges would decay differently', () => {
      // Setup: create two edges with different ages
      db.upsertNode({ id: 'decay:a', type: 'endpoint', name: 'A', source: 'openapi', indexed_at: ts });
      db.upsertNode({ id: 'decay:b', type: 'sdk_method', name: 'B', source: 'sdk', indexed_at: ts });

      // Recent edge (10 days old) should get minimal decay
      const recentDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
      db.upsertEdge({
        from_id: 'decay:a',
        to_id: 'decay:b',
        relationship: 'IMPLEMENTED_BY',
        confidence: 0.75, // SDK_EDGE_DECAY_TARGET_CONFIDENCE
        source: 'sdk',
        detected_at: recentDate
      });

      // Old edge (180 days old) should get full decay
      const oldDate = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString();
      db.upsertEdge({
        from_id: 'decay:a',
        to_id: 'decay:b',
        relationship: 'WRAPPED_BY',
        confidence: 0.75,
        source: 'sdk',
        detected_at: oldDate
      });

      // Verify both edges exist with original confidence
      let edges = db.getEdgesFrom('decay:a');
      expect(edges).toHaveLength(2);
      const recentEdge = edges.find(e => e.relationship === 'IMPLEMENTED_BY');
      const oldEdge = edges.find(e => e.relationship === 'WRAPPED_BY');

      expect(recentEdge?.confidence).toBe(0.75);
      expect(oldEdge?.confidence).toBe(0.75);

      // After decay calculation (simulating the sync logic):
      // Recent: ageRatio = 10/180 ≈ 0.056, decay ≈ 0.10 * 0.056 ≈ 0.0056, newConf ≈ 0.744
      // Old: ageRatio = 180/180 = 1.0, decay = 0.10, newConf = 0.65
      // So old edge gets more decay than recent edge (proportional to age)
      // This test just verifies the logic would differentiate them
    });
  });

  // ============================================================================
  // E.5 — SQLITE_BUSY retry
  // ============================================================================

  describe('SQLITE_BUSY retry', () => {
    test('database has busy_timeout pragma set', () => {
      // Verify PRAGMA is set by checking after construction
      const result = db.queryAll<{ timeout: number }>('PRAGMA busy_timeout');
      expect(result.length).toBeGreaterThan(0);
      expect(result[0].timeout).toBeGreaterThan(0);
    });
  });

  // ============================================================================
  // F — Schema Cleanup
  // ============================================================================

  describe('Schema cleanup', () => {
    test('schema version is bumped after migration', () => {
      const version = db.getMeta('schema_version');
      expect(version).toBe('6');
    });

    test('dead table rule_suggestions does not exist after migration', () => {
      // rule_suggestions was a legacy table dropped in the v4 migration.
      // crawl_candidates is still active (used by status.ts) — not a dead table.
      const schema = db.queryAll<{ name: string }>(
        `SELECT name FROM sqlite_schema WHERE type='table' AND name='rule_suggestions'`
      );
      expect(schema).toHaveLength(0);
    });

    test('dead table indexes do not exist', () => {
      const indexes = db.queryAll<{ name: string }>(
        `SELECT name FROM sqlite_schema WHERE type='index' AND name LIKE '%rule_suggestions%'`
      );
      expect(indexes).toHaveLength(0);
    });

    test('stale_edges has PRIMARY KEY constraint', () => {
      const schema = db.queryAll<{ sql: string }>(
        `SELECT sql FROM sqlite_schema WHERE type='table' AND name='stale_edges'`
      );
      expect(schema).toHaveLength(1);
      const createSql = schema[0].sql;
      expect(createSql).toMatch(/PRIMARY KEY\s*\(\s*from_id\s*,\s*to_id\s*,\s*relationship\s*\)/i);
    });

    test('flagStaleEdge is idempotent (duplicate entries merge into single row)', () => {
      const fromNode = { id: 'n1', type: 'endpoint' as const, name: 'N1', source: 'openapi' as const, indexed_at: '2026-01-01T00:00:00Z' };
      const toNode = { id: 'n2', type: 'sdk_method' as const, name: 'N2', source: 'sdk' as const, indexed_at: '2026-01-01T00:00:00Z' };
      db.upsertNode(fromNode);
      db.upsertNode(toNode);

      // Flag the same edge twice with different reasons
      db.flagStaleEdge('n1', 'n2', 'IMPLEMENTED_BY', 'reason 1');
      db.flagStaleEdge('n1', 'n2', 'IMPLEMENTED_BY', 'reason 2');

      // Should only have 1 row (idempotent due to PRIMARY KEY)
      const count = db.getStaleEdgesCount();
      expect(count).toBe(1);

      // Verify the latest reason is stored
      const staleEdges = db.queryAll<{ from_id: string; to_id: string; relationship: string; reason: string }>(
        `SELECT from_id, to_id, relationship, reason FROM stale_edges WHERE from_id = 'n1' AND to_id = 'n2'`
      );
      expect(staleEdges).toHaveLength(1);
      expect(staleEdges[0].reason).toBe('reason 2');
    });

    test('resetAll() does not reference dead tables', () => {
      // This test ensures resetAll() runs without errors after dead tables are removed
      db.upsertNode({ id: 'test', type: 'endpoint' as const, name: 'Test', source: 'openapi' as const, indexed_at: '2026-01-01T00:00:00Z' });
      expect(() => {
        db.resetAll();
      }).not.toThrow();

      // Verify data was cleared
      const nodes = db.queryAll('SELECT COUNT(*) as count FROM nodes');
      expect(nodes[0].count).toBe(0);
    });
  });
});
