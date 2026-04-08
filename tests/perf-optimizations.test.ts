/**
 * Tests for performance optimizations:
 * - BFS level-batched traversal (db.traverse)
 * - getEdgesToBatch with relationship filter
 * - check-parity batched node lookups
 * - search extractBestToken deduplication
 * - session-start merged version query
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { DB } from '../src/db';
import { search } from '../src/tools/search';
import { checkParity } from '../src/tools/check-parity';
import { sessionStart } from '../src/tools/session-start';

describe('Performance Optimizations', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });

  afterEach(() => {
    db.close();
  });

  // ============================================================================
  // BFS Level-Batched Traversal
  // ============================================================================

  describe('BFS level-batched traversal', () => {
    function seedChain(length: number) {
      // Create a linear chain: n0 → n1 → n2 → ... → nN
      for (let i = 0; i <= length; i++) {
        db.upsertNode({
          id: `chain:n${i}`,
          type: 'sdk_method',
          name: `N${i}`,
          source: 'sdk',
          indexed_at: '2026-01-01T00:00:00Z',
        });
      }
      for (let i = 0; i < length; i++) {
        db.upsertEdge({
          from_id: `chain:n${i}`,
          to_id: `chain:n${i + 1}`,
          relationship: 'IMPLEMENTED_BY',
          confidence: 0.9,
          source: 'sdk',
          detected_at: '2026-01-01T00:00:00Z',
        });
      }
    }

    test('traverses a linear chain at full depth', () => {
      seedChain(5);
      const results = db.traverse('chain:n0', { direction: 'out', maxDepth: 5 });
      expect(results.length).toBe(5);
      expect(results[0].node.id).toBe('chain:n1');
      expect(results[4].node.id).toBe('chain:n5');
    });

    test('depth limiting works with batched BFS', () => {
      seedChain(5);
      const results = db.traverse('chain:n0', { direction: 'out', maxDepth: 2 });
      expect(results.length).toBe(2);
      expect(results[0].depth).toBe(1);
      expect(results[1].depth).toBe(2);
    });

    test('result limit stops traversal early', () => {
      seedChain(10);
      const results = db.traverse('chain:n0', { direction: 'out', maxDepth: 10, limit: 3 });
      expect(results.length).toBe(3);
    });

    test('wide graph batches nodes at same depth', () => {
      // Root fans out to 10 children at depth 1
      db.upsertNode({ id: 'fan:root', type: 'endpoint', name: 'Root', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      for (let i = 0; i < 10; i++) {
        db.upsertNode({
          id: `fan:child${i}`,
          type: 'sdk_method',
          name: `Child${i}`,
          source: 'sdk',
          indexed_at: '2026-01-01T00:00:00Z',
        });
        db.upsertEdge({
          from_id: 'fan:root',
          to_id: `fan:child${i}`,
          relationship: 'IMPLEMENTED_BY',
          confidence: 0.9,
          source: 'sdk',
          detected_at: '2026-01-01T00:00:00Z',
        });
      }
      const results = db.traverse('fan:root', { direction: 'out', maxDepth: 1 });
      expect(results.length).toBe(10);
      // All at depth 1
      for (const r of results) {
        expect(r.depth).toBe(1);
      }
    });

    test('cycle prevention works with batched BFS', () => {
      // A → B → C → A (cycle)
      for (const id of ['cycle:a', 'cycle:b', 'cycle:c']) {
        db.upsertNode({ id, type: 'sdk_method', name: id, source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      }
      db.upsertEdge({ from_id: 'cycle:a', to_id: 'cycle:b', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'cycle:b', to_id: 'cycle:c', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'cycle:c', to_id: 'cycle:a', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });

      const results = db.traverse('cycle:a', { direction: 'out', maxDepth: 10 });
      // Should visit B and C but not revisit A
      expect(results.length).toBe(2);
      const ids = results.map(r => r.node.id);
      expect(ids).toContain('cycle:b');
      expect(ids).toContain('cycle:c');
    });

    test('bidirectional traversal at multiple depths', () => {
      // A → B → C, D → B (B has both in and out edges)
      for (const id of ['bi:a', 'bi:b', 'bi:c', 'bi:d']) {
        db.upsertNode({ id, type: 'sdk_method', name: id, source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      }
      db.upsertEdge({ from_id: 'bi:a', to_id: 'bi:b', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'bi:b', to_id: 'bi:c', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'bi:d', to_id: 'bi:b', relationship: 'DEMONSTRATED_BY', confidence: 0.85, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });

      const results = db.traverse('bi:b', { direction: 'both', maxDepth: 2 });
      const ids = results.map(r => r.node.id);
      expect(ids).toContain('bi:a');
      expect(ids).toContain('bi:c');
      expect(ids).toContain('bi:d');
    });

    test('relationship filter applied during batch fetch', () => {
      db.upsertNode({ id: 'rf:a', type: 'endpoint', name: 'A', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'rf:b', type: 'sdk_method', name: 'B', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'rf:c', type: 'tf_field', name: 'C', source: 'terraform', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'rf:a', to_id: 'rf:b', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'rf:a', to_id: 'rf:c', relationship: 'WRAPPED_BY', confidence: 0.9, source: 'terraform', detected_at: '2026-01-01T00:00:00Z' });

      const implOnly = db.traverse('rf:a', { direction: 'out', relationship: 'IMPLEMENTED_BY' });
      expect(implOnly.length).toBe(1);
      expect(implOnly[0].edge.relationship).toBe('IMPLEMENTED_BY');

      const wrapOnly = db.traverse('rf:a', { direction: 'out', relationship: 'WRAPPED_BY' });
      expect(wrapOnly.length).toBe(1);
      expect(wrapOnly[0].edge.relationship).toBe('WRAPPED_BY');
    });

    test('metadata filter applied during batch traversal', () => {
      db.upsertNode({ id: 'mf:root', type: 'endpoint', name: 'Root', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'mf:go', type: 'sdk_method', name: 'GoMethod', source: 'sdk', metadata: { language: 'go' }, indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'mf:java', type: 'sdk_method', name: 'JavaMethod', source: 'sdk', metadata: { language: 'java' }, indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'mf:root', to_id: 'mf:go', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'mf:root', to_id: 'mf:java', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });

      const goOnly = db.traverse('mf:root', { direction: 'out', filterMetadata: { language: 'go' } });
      expect(goOnly.length).toBe(1);
      expect(goOnly[0].node.id).toBe('mf:go');
    });

    test('PARITY_GAP cap respected in batched BFS', () => {
      // Create root with many PARITY_GAP edges
      db.upsertNode({ id: 'pg:root', type: 'endpoint', name: 'Root', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      for (let i = 0; i < 20; i++) {
        db.upsertNode({ id: `pg:gap${i}`, type: 'tf_field', name: `Gap${i}`, source: 'terraform', indexed_at: '2026-01-01T00:00:00Z' });
        db.upsertEdge({
          from_id: 'pg:root',
          to_id: `pg:gap${i}`,
          relationship: 'PARITY_GAP',
          confidence: 0.7,
          source: 'terraform',
          detected_at: '2026-01-01T00:00:00Z',
        });
      }

      const results = db.traverse('pg:root', { direction: 'out', limit: 50 });
      const gapCount = results.filter(r => r.edge.relationship === 'PARITY_GAP').length;
      // PARITY_GAP_TRAVERSAL_CAP is 5 (from config.ts)
      expect(gapCount).toBeLessThanOrEqual(5);
    });

    test('missing nodes in batch do not crash traversal', () => {
      // Create edge then delete target node to simulate orphaned/stale edge
      db.upsertNode({ id: 'ghost:root', type: 'endpoint', name: 'Root', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'ghost:target', type: 'sdk_method', name: 'Target', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'ghost:root', to_id: 'ghost:target', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      // Delete target node — disable FK to simulate orphaned edge
      db.queryAll('PRAGMA foreign_keys = OFF', []);
      db.queryAll('DELETE FROM nodes WHERE id = ?', ['ghost:target']);
      db.queryAll('PRAGMA foreign_keys = ON', []);

      // Should not throw
      const results = db.traverse('ghost:root', { direction: 'out' });
      expect(results.length).toBe(0); // missing node skipped
    });

    test('empty graph returns no results', () => {
      db.upsertNode({ id: 'lonely:node', type: 'endpoint', name: 'Lonely', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      const results = db.traverse('lonely:node', { direction: 'both' });
      expect(results.length).toBe(0);
    });

    test('nonexistent root returns empty results', () => {
      const results = db.traverse('does:not:exist', { direction: 'out' });
      expect(results.length).toBe(0);
    });
  });

  // ============================================================================
  // getEdgesToBatch with relationship filter
  // ============================================================================

  describe('getEdgesToBatch with relationship filter', () => {
    test('returns all edges when no relationship specified', () => {
      db.upsertNode({ id: 'eb:a', type: 'endpoint', name: 'A', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'eb:b', type: 'sdk_method', name: 'B', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'eb:c', type: 'tf_field', name: 'C', source: 'terraform', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'eb:b', to_id: 'eb:a', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'eb:c', to_id: 'eb:a', relationship: 'WRAPPED_BY', confidence: 0.9, source: 'terraform', detected_at: '2026-01-01T00:00:00Z' });

      const batch = db.getEdgesToBatch(['eb:a']);
      expect(batch.get('eb:a')!.length).toBe(2);
    });

    test('filters by relationship type', () => {
      db.upsertNode({ id: 'ebf:a', type: 'endpoint', name: 'A', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'ebf:b', type: 'sdk_method', name: 'B', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'ebf:c', type: 'tf_field', name: 'C', source: 'terraform', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'ebf:b', to_id: 'ebf:a', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'ebf:c', to_id: 'ebf:a', relationship: 'WRAPPED_BY', confidence: 0.9, source: 'terraform', detected_at: '2026-01-01T00:00:00Z' });

      const implOnly = db.getEdgesToBatch(['ebf:a'], 'IMPLEMENTED_BY');
      expect(implOnly.get('ebf:a')!.length).toBe(1);
      expect(implOnly.get('ebf:a')![0].relationship).toBe('IMPLEMENTED_BY');
    });

    test('returns empty arrays for nodes with no matching edges', () => {
      db.upsertNode({ id: 'ebm:a', type: 'endpoint', name: 'A', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      const batch = db.getEdgesToBatch(['ebm:a']);
      expect(batch.get('ebm:a')).toEqual([]);
    });

    test('handles empty input array', () => {
      const batch = db.getEdgesToBatch([]);
      expect(batch.size).toBe(0);
    });

    test('batches multiple target nodes in one query', () => {
      for (const id of ['mt:a', 'mt:b', 'mt:c', 'mt:src']) {
        db.upsertNode({ id, type: 'sdk_method', name: id, source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      }
      db.upsertEdge({ from_id: 'mt:src', to_id: 'mt:a', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'mt:src', to_id: 'mt:b', relationship: 'DEMONSTRATED_BY', confidence: 0.8, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });

      const batch = db.getEdgesToBatch(['mt:a', 'mt:b', 'mt:c']);
      expect(batch.get('mt:a')!.length).toBe(1);
      expect(batch.get('mt:b')!.length).toBe(1);
      expect(batch.get('mt:c')!.length).toBe(0);
    });
  });

  // ============================================================================
  // check-parity batched lookups
  // ============================================================================

  describe('check-parity batched lookups', () => {
    test('finds terraform resource via candidate batch', () => {
      db.upsertNode({
        id: 'file:terraform-provider-okta/docs/resources/app_oauth.md',
        type: 'tf_resource',
        name: 'okta_app_oauth',
        source: 'terraform',
        indexed_at: '2026-01-01T00:00:00Z',
      });
      const result = checkParity(db, { identifier: 'okta_app_oauth' });
      expect(result.node).not.toBeNull();
      expect(result.node!.name).toBe('okta_app_oauth');
    });

    test('finds terraform resource via FTS fallback batch', () => {
      db.upsertNode({
        id: 'tf_resource:okta_policy_signon',
        type: 'tf_resource',
        name: 'okta_policy_signon',
        source: 'terraform',
        indexed_at: '2026-01-01T00:00:00Z',
      });
      db.insertChunk('tf_resource:okta_policy_signon', 'okta policy signon sign on authentication');

      const result = checkParity(db, { identifier: 'policy_signon' });
      expect(result.node).not.toBeNull();
    });

    test('returns UNKNOWN when nothing matches any fallback', () => {
      const result = checkParity(db, { identifier: 'completely_nonexistent_xyzzy' });
      expect(result.verdict).toBe('UNKNOWN');
      expect(result.node).toBeNull();
    });
  });

  // ============================================================================
  // search extractBestToken deduplication
  // ============================================================================

  describe('search extractBestToken dedup', () => {
    test('tier1 and tier2 fallback both return results from single token extraction', () => {
      // Seed data only in FTS chunks (tier 1) — no summaries
      db.upsertNode({
        id: 'dedup:method',
        type: 'sdk_method',
        name: 'authenticateWithCredentials',
        source: 'sdk',
        indexed_at: '2026-01-01T00:00:00Z',
      });
      db.insertChunk('dedup:method', 'authenticateWithCredentials okta auth flow');

      // Query with a multi-word phrase that will need fallback
      const result = search(db, { query: 'authenticateWithCredentials flow' });
      expect(result.results.length).toBeGreaterThan(0);
    });

    test('empty query returns UNKNOWN without error', () => {
      const result = search(db, { query: '' });
      expect(result.verdict).toBe('UNKNOWN');
    });
  });

  // ============================================================================
  // session-start merged version query
  // ============================================================================

  describe('session-start merged version query', () => {
    test('returns both SDK and endpoint versions from single query', () => {
      db.upsertNode({
        id: 'sdk_method:okta-sdk-golang:ListUsers',
        type: 'sdk_method',
        name: 'ListUsers',
        source: 'sdk',
        version: 'v5.0.0',
        indexed_at: '2026-01-01T00:00:00Z',
      });
      db.upsertNode({
        id: 'endpoint:GET /api/v1/users',
        type: 'endpoint',
        name: 'GET /api/v1/users',
        source: 'openapi',
        version: '2024.06.0',
        indexed_at: '2026-01-01T00:00:00Z',
      });

      const result = sessionStart(db);
      expect(result.coverage.sdks).toContain('v5.0.0');
      expect(result.coverage.specs).toContain('2024.06.0');
    });

    test('handles no versioned nodes gracefully', () => {
      const result = sessionStart(db);
      expect(result.coverage.sdks).toEqual([]);
      expect(result.coverage.specs).toEqual([]);
    });

    test('deduplicates versions across nodes', () => {
      // Two SDK methods with same version
      db.upsertNode({ id: 'ver:a', type: 'sdk_method', name: 'A', source: 'sdk', version: 'v1.0', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'ver:b', type: 'sdk_method', name: 'B', source: 'sdk', version: 'v1.0', indexed_at: '2026-01-01T00:00:00Z' });

      const result = sessionStart(db);
      // DISTINCT in SQL ensures no duplicates
      const v1Count = result.coverage.sdks.filter(v => v === 'v1.0').length;
      expect(v1Count).toBe(1);
    });
  });

  // ============================================================================
  // getNodesBatch
  // ============================================================================

  describe('getNodesBatch', () => {
    test('returns all requested nodes in one call', () => {
      db.upsertNode({ id: 'bn:a', type: 'endpoint', name: 'A', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'bn:b', type: 'sdk_method', name: 'B', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });

      const batch = db.getNodesBatch(['bn:a', 'bn:b']);
      expect(batch.size).toBe(2);
      expect(batch.get('bn:a')!.name).toBe('A');
      expect(batch.get('bn:b')!.name).toBe('B');
    });

    test('omits missing nodes from result map', () => {
      db.upsertNode({ id: 'bn:exists', type: 'endpoint', name: 'Exists', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });

      const batch = db.getNodesBatch(['bn:exists', 'bn:missing']);
      expect(batch.size).toBe(1);
      expect(batch.has('bn:exists')).toBe(true);
      expect(batch.has('bn:missing')).toBe(false);
    });

    test('handles empty input', () => {
      const batch = db.getNodesBatch([]);
      expect(batch.size).toBe(0);
    });
  });
});
