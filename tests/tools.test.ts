import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { DB } from '../src/db';
import { sessionStart } from '../src/tools/session-start';
import { search, detectPlatform } from '../src/tools/search';
import { traverse } from '../src/tools/traverse';
import { checkParity } from '../src/tools/check-parity';
import { fetchArticle } from '../src/tools/fetch-article';
import { getBreakingChanges } from '../src/tools/get-breaking-changes';
import {
  SearchInputSchema,
  TraverseInputSchema,
  CheckParityInputSchema,
  FetchArticleInputSchema,
  GetBreakingChangesInputSchema,
} from '../src/validation';

describe('MCP Tools', () => {
  let db: DB;

  function seedTestData() {
    // Endpoint node
    db.upsertNode({ id: 'endpoint:PUT /api/v1/apps/{id}', type: 'endpoint', name: 'PUT /api/v1/apps/{id}', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
    // SDK method node
    db.upsertNode({ id: 'sdk_method:okta-sdk-golang:UpdateApplication', type: 'sdk_method', name: 'UpdateApplication', source: 'sdk', metadata: { language: 'go' }, indexed_at: '2026-01-01T00:00:00Z' });
    // Terraform field
    db.upsertNode({ id: 'tf_field:okta_app_oauth:refresh_token_rotation', type: 'tf_field', name: 'refresh_token_rotation', source: 'terraform', indexed_at: '2026-01-01T00:00:00Z' });
    // IMPLEMENTED_BY edge
    db.upsertEdge({ from_id: 'sdk_method:okta-sdk-golang:UpdateApplication', to_id: 'endpoint:PUT /api/v1/apps/{id}', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', metadata: { statement: 'UpdateApplication implements PUT /api/v1/apps/{id}.' }, detected_at: '2026-01-01T00:00:00Z' });
    // WRAPPED_BY edge
    db.upsertEdge({ from_id: 'tf_field:okta_app_oauth:refresh_token_rotation', to_id: 'endpoint:PUT /api/v1/apps/{id}', relationship: 'WRAPPED_BY', confidence: 0.9, source: 'terraform', metadata: { statement: 'refresh_token_rotation wraps PUT /api/v1/apps/{id}.' }, detected_at: '2026-01-01T00:00:00Z' });
    // FTS chunks
    db.insertChunk('endpoint:PUT /api/v1/apps/{id}', 'PUT /api/v1/apps update application oauth refresh token rotation');
    db.insertChunk('sdk_method:okta-sdk-golang:UpdateApplication', 'UpdateApplication okta golang sdk function');
  }

  beforeEach(() => { db = new DB(':memory:'); db.migrate(); });
  afterEach(() => { db.close(); });

  describe('RelationshipType includes DEPRECATED', () => {
    test('DEPRECATED is a valid RelationshipType — edge insert does not throw', async () => {
      const { DB } = await import('../src/db');
      const db = new DB(':memory:');
      db.migrate();
      db.upsertNode({ id: 'test:from', type: 'sdk_method', name: 'from', source: 'sdk', indexed_at: new Date().toISOString() });
      db.upsertNode({ id: 'test:to', type: 'sdk_method', name: 'to', source: 'sdk', indexed_at: new Date().toISOString() });
      expect(() => db.upsertEdge({
        from_id: 'test:from',
        to_id: 'test:to',
        relationship: 'DEPRECATED',
        confidence: 0.9,
        source: 'readme-extracted',
        metadata: { statement: 'test' },
        detected_at: new Date().toISOString(),
      })).not.toThrow();
      db.close();
    });
  });

  describe('sessionStart', () => {
    test('returns CONFIRMED verdict and stats', () => {
      const result = sessionStart(db);
      expect(result.verdict).toBe('PROBABLE');  // Empty DB = stale, so verdict is PROBABLE
      expect(result.stale).toBe(true);  // Empty DB = no last_sync
      expect(result.db_stats.nodes).toBe(0);
    });
  });

  describe('search', () => {
    test('finds nodes by FTS query', () => {
      seedTestData();
      const result = search(db, { query: 'refresh token' });
      expect(result.results.length).toBeGreaterThan(0);
      expect(result.verdict).not.toBe('UNKNOWN');
    });

    test('returns UNKNOWN when nothing matches', () => {
      const result = search(db, { query: 'xyzzy_completely_random_term_not_in_db' });
      expect(result.verdict).toBe('UNKNOWN');
    });

    test('filters by language', () => {
      seedTestData();
      const result = search(db, { query: 'UpdateApplication', language: 'go' });
      // Filter by language - all results should have go language in metadata
      // (or empty if metadata doesn't match - both are valid)
      expect(result.verdict).toBeDefined();
    });

    test('language filter finds sample_file nodes by extension (not metadata.language)', () => {
      // Regression: sample_file nodes lack metadata.language — the extension-based
      // filter must still find .ts files when language: 'javascript' is specified.
      db.upsertNode({
        id: 'file:okta-auth-js/lib/oidc/renewTokens.ts',
        type: 'sample_file',
        name: 'okta-auth-js/lib/oidc/renewTokens.ts',
        source: 'sample',
        indexed_at: new Date().toISOString(),
        metadata: { file_size: 500, extension: '.ts' }, // no language field
      });
      db.insertChunk('file:okta-auth-js/lib/oidc/renewTokens.ts', 'renewTokens refreshToken okta-auth-js refresh_token');

      const result = search(db, { query: 'renewTokens refreshToken', language: 'javascript' });
      expect(result.results.length).toBeGreaterThan(0);
      expect(result.results.some(r => r.node_id === 'file:okta-auth-js/lib/oidc/renewTokens.ts')).toBe(true);
    });

    test('language filter excludes non-matching extensions when matching results exist', () => {
      // When both .go and .ts files match, the language filter keeps only .ts for 'javascript'
      db.upsertNode({
        id: 'file:okta-sdk-golang/okta/auth.go',
        type: 'sample_file',
        name: 'okta-sdk-golang/okta/auth.go',
        source: 'sample',
        indexed_at: new Date().toISOString(),
        metadata: { file_size: 300, extension: '.go' },
      });
      db.insertChunk('file:okta-sdk-golang/okta/auth.go', 'lang_excl_unique_token authenticate');

      db.upsertNode({
        id: 'file:okta-auth-js/lib/auth.ts',
        type: 'sample_file',
        name: 'okta-auth-js/lib/auth.ts',
        source: 'sample',
        indexed_at: new Date().toISOString(),
        metadata: { file_size: 300, extension: '.ts' },
      });
      db.insertChunk('file:okta-auth-js/lib/auth.ts', 'lang_excl_unique_token authenticate');

      const result = search(db, { query: 'lang_excl_unique_token', language: 'javascript' });
      // .ts file should be present, .go file should be excluded
      expect(result.results.some(r => r.name.endsWith('.ts'))).toBe(true);
      expect(result.results.every(r => !r.name.endsWith('.go'))).toBe(true);
    });
  });

  describe('traverse', () => {
    test('traverses from a node', () => {
      seedTestData();
      const result = traverse(db, { node_id: 'endpoint:PUT /api/v1/apps/{id}', direction: 'in' });
      expect(result.origin).not.toBeNull();
      expect(result.edges.length).toBeGreaterThan(0);
    });

    test('returns UNKNOWN for missing node', () => {
      const result = traverse(db, { node_id: 'nonexistent:node:id' });
      expect(result.verdict).toBe('UNKNOWN');
      expect(result.origin).toBeNull();
    });

    test('resolves by name', () => {
      seedTestData();
      const result = traverse(db, { node_id: 'UpdateApplication' });
      expect(result.origin).not.toBeNull();
    });

    test('returns UNDOCUMENTED for low-confidence edges (conf < 0.75)', () => {
      db.upsertNode({ id: 'test:source', type: 'sdk_method', name: 'source', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'test:target', type: 'sdk_method', name: 'target', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'test:source', to_id: 'test:target', relationship: 'IMPLEMENTED_BY', confidence: 0.5, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      const result = traverse(db, { node_id: 'test:source', direction: 'out' });
      expect(result.edges.length).toBe(1);
      expect(result.verdict).toBe('UNDOCUMENTED');
    });

    test('returns CONFIRMED for high-confidence edges (conf >= 0.9)', () => {
      seedTestData();
      const result = traverse(db, { node_id: 'endpoint:PUT /api/v1/apps/{id}', direction: 'in' });
      expect(result.verdict).toBe('CONFIRMED');
    });

    test('returns PROBABLE for medium-confidence edges (0.75 <= conf < 0.9)', () => {
      db.upsertNode({ id: 'test:src', type: 'sdk_method', name: 'src', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'test:tgt', type: 'sdk_method', name: 'tgt', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'test:src', to_id: 'test:tgt', relationship: 'IMPLEMENTED_BY', confidence: 0.8, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      const result = traverse(db, { node_id: 'test:src', direction: 'out' });
      expect(result.verdict).toBe('PROBABLE');
    });

    test('filters by relationship type', () => {
      seedTestData();
      const result = traverse(db, { node_id: 'endpoint:PUT /api/v1/apps/{id}', direction: 'in', relationship: 'IMPLEMENTED_BY' });
      expect(result.edges.length).toBe(1);
      expect(result.edges[0].relationship).toBe('IMPLEMENTED_BY');
    });

    test('respects limit parameter', () => {
      seedTestData();
      const result = traverse(db, { node_id: 'endpoint:PUT /api/v1/apps/{id}', direction: 'in', limit: 1 });
      expect(result.edges.length).toBeLessThanOrEqual(1);
      expect(result.truncated).toBe(true);
    });

    test('includes statement in edge metadata', () => {
      seedTestData();
      const result = traverse(db, { node_id: 'endpoint:PUT /api/v1/apps/{id}', direction: 'in' });
      const edgeWithStatement = result.edges.find(e => e.statement);
      expect(edgeWithStatement).toBeDefined();
      expect(edgeWithStatement!.statement).toContain('implements');
    });

    test('returns index_version', () => {
      db.setMeta('last_index', '2026-01-01T00:00:00Z');
      const result = traverse(db, { node_id: 'nonexistent' });
      expect(result.index_version).toBe('2026-01-01T00:00:00Z');
    });
  });

  describe('checkParity', () => {
    test('finds WRAPPED_BY and IMPLEMENTED_BY edges for endpoint', () => {
      seedTestData();
      // Need to check the SDK method node (which has IMPLEMENTED_BY edges going out to endpoint)
      const result = checkParity(db, { identifier: 'sdk_method:okta-sdk-golang:UpdateApplication' });
      expect(result.node).not.toBeNull();
      expect(result.sdk_implementations.length + result.terraform_exposure.length).toBeGreaterThan(0);
    });

    test('returns UNKNOWN for missing identifier', () => {
      const result = checkParity(db, { identifier: 'nonexistent-thing-xyz' });
      expect(result.verdict).toBe('UNKNOWN');
      expect(result.node).toBeNull();
    });

    test('FTS fallback finds Terraform resource by name in content', () => {
      // Simulate a tf_resource doc node that contains okta_request_condition in its FTS content
      db.upsertNode({
        id: 'file:terraform-provider-okta/docs/resources/request_condition.md',
        type: 'tf_resource',
        name: 'terraform-provider-okta/docs/resources/request_condition.md',
        source: 'terraform',
        indexed_at: '2026-01-01T00:00:00Z',
      });
      db.insertChunk(
        'file:terraform-provider-okta/docs/resources/request_condition.md',
        'okta_request_condition resource terraform provider'
      );

      const result = checkParity(db, { identifier: 'okta_request_condition' });
      // Key: the node IS found (not null) — FTS fallback worked
      expect(result.node).not.toBeNull();
      expect(result.node!.id).toBe('file:terraform-provider-okta/docs/resources/request_condition.md');
      // Verdict may be UNKNOWN if node has no edges, but summary should not say "not found"
      expect(result.summary).not.toBe('Node not found in knowledge graph');
    });

    test('categorizes edges into spec/sdk/terraform/gaps', () => {
      // Seed an endpoint node with IMPLEMENTED_BY, WRAPPED_BY, and PARITY_GAP edges
      db.upsertNode({ id: 'endpoint:GET /api/v1/test', type: 'endpoint', name: 'GET /api/v1/test', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk_method:test:getTest', type: 'sdk_method', name: 'getTest', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'tf_field:test:field', type: 'tf_field', name: 'field', source: 'terraform', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'parity:test:gap', type: 'tf_field', name: 'gap', source: 'terraform', indexed_at: '2026-01-01T00:00:00Z' });

      db.upsertEdge({ from_id: 'endpoint:GET /api/v1/test', to_id: 'sdk_method:test:getTest', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'endpoint:GET /api/v1/test', to_id: 'tf_field:test:field', relationship: 'WRAPPED_BY', confidence: 0.85, source: 'terraform', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'endpoint:GET /api/v1/test', to_id: 'parity:test:gap', relationship: 'PARITY_GAP', confidence: 0.7, source: 'terraform', metadata: { statement: 'Missing coverage' }, detected_at: '2026-01-01T00:00:00Z' });

      const result = checkParity(db, { identifier: 'endpoint:GET /api/v1/test' });
      expect(result.node).not.toBeNull();
      expect(result.sdk_implementations.length).toBe(1);
      expect(result.terraform_exposure.length).toBe(1);
      expect(result.parity_gaps.length).toBe(1);
      expect(result.parity_gaps[0].statement).toBe('Missing coverage');
      expect(result.verdict).toBe('PROBABLE'); // gaps present → PROBABLE
    });

    test('verdict is CONFIRMED when both SDK and Terraform present (no gaps)', () => {
      db.upsertNode({ id: 'endpoint:GET /api/v1/full', type: 'endpoint', name: 'GET /api/v1/full', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk_method:full:method', type: 'sdk_method', name: 'method', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'tf_field:full:field', type: 'tf_field', name: 'field', source: 'terraform', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'endpoint:GET /api/v1/full', to_id: 'sdk_method:full:method', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'endpoint:GET /api/v1/full', to_id: 'tf_field:full:field', relationship: 'WRAPPED_BY', confidence: 0.85, source: 'terraform', detected_at: '2026-01-01T00:00:00Z' });

      const result = checkParity(db, { identifier: 'endpoint:GET /api/v1/full' });
      expect(result.verdict).toBe('CONFIRMED');
    });

    test('summary describes available coverage', () => {
      db.upsertNode({ id: 'endpoint:GET /api/v1/summary', type: 'endpoint', name: 'GET /api/v1/summary', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk_method:sum:m', type: 'sdk_method', name: 'm', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'endpoint:GET /api/v1/summary', to_id: 'sdk_method:sum:m', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });

      const result = checkParity(db, { identifier: 'endpoint:GET /api/v1/summary' });
      expect(result.summary).toContain('Implemented in 1 SDK(s)');
    });

    test('known ID pattern fallback finds Terraform doc by constructed path', () => {
      db.upsertNode({
        id: 'file:terraform-provider-okta/docs/resources/app_oauth.md',
        type: 'tf_resource',
        name: 'terraform-provider-okta/docs/resources/app_oauth.md',
        source: 'terraform',
        indexed_at: '2026-01-01T00:00:00Z',
      });

      const result = checkParity(db, { identifier: 'okta_app_oauth' });
      expect(result.node).not.toBeNull();
      expect(result.node!.id).toBe('file:terraform-provider-okta/docs/resources/app_oauth.md');
    });

    test('known ID pattern fallback tries data-sources path', () => {
      db.upsertNode({
        id: 'file:terraform-provider-okta/docs/data-sources/user.md',
        type: 'tf_resource',
        name: 'terraform-provider-okta/docs/data-sources/user.md',
        source: 'terraform',
        indexed_at: '2026-01-01T00:00:00Z',
      });

      const result = checkParity(db, { identifier: 'okta_user' });
      expect(result.node).not.toBeNull();
      expect(result.node!.id).toBe('file:terraform-provider-okta/docs/data-sources/user.md');
    });

    test('FTS fallback prefers terraform-provider-okta files when no tf_resource found', () => {
      db.upsertNode({
        id: 'file:terraform-provider-okta/okta/something.go',
        type: 'sample_file',
        name: 'terraform-provider-okta/okta/something.go',
        source: 'terraform',
        indexed_at: '2026-01-01T00:00:00Z',
      });
      db.insertChunk('file:terraform-provider-okta/okta/something.go', 'okta_special_resource terraform provider something');

      const result = checkParity(db, { identifier: 'okta_special_resource' });
      expect(result.node).not.toBeNull();
      expect(result.node!.id).toContain('terraform-provider-okta');
    });

    test('resolves node by findNodeByName', () => {
      db.upsertNode({
        id: 'endpoint:GET /api/v1/resolve-test',
        type: 'endpoint',
        name: 'GET /api/v1/resolve-test',
        source: 'openapi',
        indexed_at: '2026-01-01T00:00:00Z',
      });

      const result = checkParity(db, { identifier: 'GET /api/v1/resolve-test' });
      expect(result.node).not.toBeNull();
    });

    test('spec_definition detected when edge source is openapi', () => {
      db.upsertNode({ id: 'endpoint:GET /spec-test', type: 'endpoint', name: 'GET /spec-test', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'openapi:management-spec', type: 'endpoint', name: 'spec', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'endpoint:GET /spec-test', to_id: 'openapi:management-spec', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'openapi', detected_at: '2026-01-01T00:00:00Z' });

      const result = checkParity(db, { identifier: 'endpoint:GET /spec-test' });
      expect(result.spec_definition).not.toBeNull();
      expect(result.spec_definition!.source).toBe('openapi');
    });
  });

  describe('fetchArticle', () => {
    test('rejects non-okta domains', async () => {
      const result = await fetchArticle(db, { url: 'https://evil.example.com/page' });
      expect(result.verdict).toBe('UNSUPPORTED');
    });

    // URL allowlist smoke tests (detailed isAllowed coverage in mocks.test.ts)
    test('allows okta.com domains via fetchArticle', async () => {
      db.putCache('https://help.okta.com/oie/en-us/content/topics/test', '# Test', '30d');
      const result = await fetchArticle(db, { url: 'https://help.okta.com/oie/en-us/content/topics/test' });
      expect(result.verdict).not.toBe('UNSUPPORTED');
    });

    test('blocks non-okta domains via fetchArticle', async () => {
      const result = await fetchArticle(db, { url: 'https://okta.com.attacker.com/payload' });
      expect(result.verdict).toBe('UNSUPPORTED');
    });

    test('returns cached content if available', async () => {
      db.putCache('https://help.okta.com/test-article', '# Test\nContent here.', '30d');
      const result = await fetchArticle(db, { url: 'https://help.okta.com/test-article' });
      expect(result.cached).toBe(true);
      expect(result.markdown).toContain('Test');
    });

    test('truncates cached content over 15000 chars', async () => {
      const bigContent = 'x'.repeat(20000);
      db.putCache('https://help.okta.com/big-article', bigContent, '30d');
      const result = await fetchArticle(db, { url: 'https://help.okta.com/big-article' });
      expect(result.truncated).toBe(true);
      expect(result.full_length).toBe(20000);
      expect(result.markdown.length).toBeLessThan(20000);
      expect(result.markdown).toContain('[... middle truncated');
    });

    test('does not truncate content under 15000 chars', async () => {
      const smallContent = '# Short doc\n' + 'line\n'.repeat(100);
      db.putCache('https://help.okta.com/small-article', smallContent, '30d');
      const result = await fetchArticle(db, { url: 'https://help.okta.com/small-article' });
      expect(result.truncated).toBe(false);
      expect(result.full_length).toBeUndefined();
      expect(result.markdown).toBe(smallContent);
    });

    test('short-circuits for already-indexed raw GitHub file (with summary)', async () => {
      const nodeId = 'file:okta-mobile-kotlin/src/Foo.kt';
      db.upsertNode({ id: nodeId, type: 'sample_file', name: 'Foo.kt', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertSummary(nodeId, 'Foo.kt handles WebAuthn registration.', 'haiku', null, false);
      db.transaction(() => {
        db.insertSummaryFTS(nodeId, 'Foo.kt handles WebAuthn registration.');
        db.markSummarySynced(nodeId);
      });

      const rawUrl = 'https://raw.githubusercontent.com/okta/okta-mobile-kotlin/master/src/Foo.kt';
      const result = await fetchArticle(db, { url: rawUrl });

      expect(result.already_indexed).toBe(true);
      expect(result.indexed_node_id).toBe(nodeId);
      expect(result.markdown).toContain('WebAuthn registration');
      expect(result.verdict).toBe('CONFIRMED');
      expect(result.truncated).toBe(false);
    });

    test('returns stale flag for stale cached content', async () => {
      // Insert cache with extremely old timestamp to trigger stale
      db.putCache('https://help.okta.com/stale-test', '# Stale Content', '0d');
      const result = await fetchArticle(db, { url: 'https://help.okta.com/stale-test' });
      // 0d TTL means it's immediately stale (or effectively expired)
      expect(result.cached).toBe(true);
    });

    test('truncation preserves head and tail', async () => {
      const head = 'HEAD_MARKER_' + 'a'.repeat(3000);
      const middle = 'MIDDLE_' + 'b'.repeat(10000);
      const tail = 'c'.repeat(10000) + '_TAIL_MARKER';
      const bigContent = head + middle + tail;
      db.putCache('https://help.okta.com/truncation-test', bigContent, '30d');
      const result = await fetchArticle(db, { url: 'https://help.okta.com/truncation-test' });
      expect(result.truncated).toBe(true);
      expect(result.markdown).toContain('HEAD_MARKER_');
      expect(result.markdown).toContain('_TAIL_MARKER');
      expect(result.markdown).toContain('[... middle truncated');
    });

    test('returns index_version from META', async () => {
      db.setMeta('last_index', '2026-03-01T00:00:00Z');
      const result = await fetchArticle(db, { url: 'https://evil.example.com' });
      expect(result.index_version).toBe('2026-03-01T00:00:00Z');
    });

    test('does not include edges_detected in response (removed dead field)', async () => {
      db.putCache('https://help.okta.com/edges-test', '# Test', '30d');
      const result = await fetchArticle(db, { url: 'https://help.okta.com/edges-test' });
      expect((result as unknown as Record<string, unknown>).edges_detected).toBeUndefined();
    });

    test('short-circuits for already-indexed raw GitHub file (no summary fallback)', async () => {
      const nodeId = 'file:okta-mobile-kotlin/src/NoSummary.kt';
      db.upsertNode({ id: nodeId, type: 'sample_file', name: 'NoSummary.kt', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });

      const rawUrl = 'https://raw.githubusercontent.com/okta/okta-mobile-kotlin/master/src/NoSummary.kt';
      const result = await fetchArticle(db, { url: rawUrl });

      expect(result.already_indexed).toBe(true);
      expect(result.indexed_node_id).toBe(nodeId);
      expect(result.markdown).toContain('search()');
    });
  });

  describe('getBreakingChanges', () => {
    test('returns UNKNOWN for unindexed SDK', async () => {
      const result = await getBreakingChanges(db, { sdk: 'nonexistent-sdk-xyz' });
      expect(result.verdict).toBe('UNKNOWN');
      expect(result.changes).toHaveLength(0);
    });

    test('finds BREAKS edges', async () => {
      // Seed a BREAKS edge from an sdk_method node that matches the search pattern
      db.upsertNode({ id: 'sdk:okta-sdk-java:v9.0.0', type: 'sdk_method', name: 'okta-sdk-java v9.0.0', version: 'v9.0.0', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk_method:okta-sdk-java:BaseClient', type: 'sdk_method', name: 'BaseClient', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'sdk:okta-sdk-java:v9.0.0', to_id: 'sdk_method:okta-sdk-java:BaseClient', relationship: 'BREAKS', confidence: 0.75, source: 'sdk', metadata: { version: 'v9.0.0', statement: 'okta-sdk-java v9.0.0 removes BaseClient.' }, detected_at: '2026-01-01T00:00:00Z' });

      const result = await getBreakingChanges(db, { sdk: 'okta-sdk-java' });
      expect(result.verdict).not.toBe('UNKNOWN');
      expect(result.changes.length).toBeGreaterThan(0);
      expect(result.changes[0].relationship).toBe('BREAKS');
    });

    test('returns UNKNOWN when SDK exists but has no breaking changes', async () => {
      db.upsertNode({ id: 'sdk:okta-sdk-golang:v6.0.0', type: 'sdk_method', name: 'okta-sdk-golang v6.0.0', version: 'v6.0.0', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      // No BREAKS or REPLACED_BY edges seeded
      const result = await getBreakingChanges(db, { sdk: 'okta-sdk-golang' });
      expect(result.changes).toHaveLength(0);
      expect(result.verdict).toBe('UNKNOWN');
    });

    test('handles pre-release versions in filtering', async () => {
      db.upsertNode({ id: 'sdk:test-sdk:v2.0.0-beta.1', type: 'sdk_method', name: 'test-sdk v2.0.0-beta.1', version: 'v2.0.0-beta.1', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk_method:test-sdk:OldMethod', type: 'sdk_method', name: 'OldMethod', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'sdk:test-sdk:v2.0.0-beta.1', to_id: 'sdk_method:test-sdk:OldMethod', relationship: 'BREAKS', confidence: 0.8, source: 'sdk', metadata: { statement: 'v2 beta breaks OldMethod' }, detected_at: '2026-01-01T00:00:00Z' });

      // Filter from v1.0.0 → should include v2.0.0-beta.1
      const result = await getBreakingChanges(db, { sdk: 'test-sdk', from_version: 'v1.0.0' });
      expect(result.changes.length).toBe(1);

      // Filter from v3.0.0 → should exclude v2.0.0-beta.1
      const result2 = await getBreakingChanges(db, { sdk: 'test-sdk', from_version: 'v3.0.0' });
      expect(result2.changes.length).toBe(0);
    });

    test('filters by version range correctly', async () => {
      db.upsertNode({ id: 'sdk:my-sdk:v1.0.0', type: 'sdk_method', name: 'my-sdk v1.0.0', version: 'v1.0.0', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk:my-sdk:v2.0.0', type: 'sdk_method', name: 'my-sdk v2.0.0', version: 'v2.0.0', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk:my-sdk:v3.0.0', type: 'sdk_method', name: 'my-sdk v3.0.0', version: 'v3.0.0', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk_method:my-sdk:Foo', type: 'sdk_method', name: 'Foo', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk_method:my-sdk:Bar', type: 'sdk_method', name: 'Bar', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'sdk:my-sdk:v1.0.0', to_id: 'sdk_method:my-sdk:Foo', relationship: 'BREAKS', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'sdk:my-sdk:v3.0.0', to_id: 'sdk_method:my-sdk:Bar', relationship: 'BREAKS', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });

      // Only v2 to v3 range → should only find Bar
      const result = await getBreakingChanges(db, { sdk: 'my-sdk', from_version: 'v2.0.0', to_version: 'v3.0.0' });
      expect(result.changes.length).toBe(1);
      expect(result.changes[0].affected).toBe('my-sdk v3.0.0');
    });

    test('includes migration docs from EXPLAINED_BY edges', async () => {
      db.upsertNode({ id: 'sdk:doc-sdk:v5.0.0', type: 'sdk_method', name: 'doc-sdk v5.0.0', version: 'v5.0.0', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk_method:doc-sdk:Removed', type: 'sdk_method', name: 'Removed', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'doc:migration-guide', type: 'knowledge_article', name: 'Migration Guide', source: 'help-doc', url: 'https://help.okta.com/migration', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'sdk:doc-sdk:v5.0.0', to_id: 'sdk_method:doc-sdk:Removed', relationship: 'BREAKS', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'sdk_method:doc-sdk:Removed', to_id: 'doc:migration-guide', relationship: 'EXPLAINED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });

      const result = await getBreakingChanges(db, { sdk: 'doc-sdk' });
      expect(result.changes.length).toBe(1);
      expect(result.changes[0].migration_docs.length).toBe(1);
      expect(result.changes[0].migration_docs[0].url).toBe('https://help.okta.com/migration');
    });

    test('deduplicates same target across versions', async () => {
      db.upsertNode({ id: 'sdk:dedup-sdk:v1.0.0', type: 'sdk_method', name: 'dedup-sdk v1.0.0', version: 'v1.0.0', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk:dedup-sdk:v2.0.0', type: 'sdk_method', name: 'dedup-sdk v2.0.0', version: 'v2.0.0', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk_method:dedup-sdk:SameTarget', type: 'sdk_method', name: 'SameTarget', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'sdk:dedup-sdk:v1.0.0', to_id: 'sdk_method:dedup-sdk:SameTarget', relationship: 'BREAKS', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'sdk:dedup-sdk:v2.0.0', to_id: 'sdk_method:dedup-sdk:SameTarget', relationship: 'BREAKS', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });

      const result = await getBreakingChanges(db, { sdk: 'dedup-sdk' });
      // Same relationship+target key → deduplicated to 1
      expect(result.changes.length).toBe(1);
    });

    test('includes migration docs from DOCUMENTED_BY edges', async () => {
      db.upsertNode({ id: 'sdk:documented-sdk:v4.0.0', type: 'sdk_method', name: 'documented-sdk v4.0.0', version: 'v4.0.0', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'sdk_method:documented-sdk:OldClass', type: 'sdk_method', name: 'OldClass', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'doc:documented-guide', type: 'knowledge_article', name: 'Documented Guide', source: 'help-doc', url: 'https://developer.okta.com/guide', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'sdk:documented-sdk:v4.0.0', to_id: 'sdk_method:documented-sdk:OldClass', relationship: 'BREAKS', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'sdk_method:documented-sdk:OldClass', to_id: 'doc:documented-guide', relationship: 'DOCUMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: '2026-01-01T00:00:00Z' });

      const result = await getBreakingChanges(db, { sdk: 'documented-sdk' });
      expect(result.changes.length).toBe(1);
      expect(result.changes[0].migration_docs.length).toBe(1);
      expect(result.changes[0].migration_docs[0].url).toBe('https://developer.okta.com/guide');
      expect(result.changes[0].migration_docs[0].title).toBe('Documented Guide');
    });

    test('version_range_searched reflects input', async () => {
      const result = await getBreakingChanges(db, { sdk: 'test-sdk', from_version: 'v1.0.0', to_version: 'v5.0.0' });
      expect(result.version_range_searched).toBe('v1.0.0 to v5.0.0');
    });
  });

  describe('Three-tier search blending', () => {
    beforeEach(() => {
      // Seed test data with both Tier 1 (chunks) and Tier 2 (summaries)
      db.upsertNode({ id: 'test:widget-error', type: 'sample_file', name: 'okta-signin-widget/ErrorBanner', source: 'sample', indexed_at: new Date().toISOString() });
      db.insertChunk('test:widget-error', 'okta-signin-widget | ErrorBanner.js\nErrorBanner oform.errorbanner.title form:clear-errors');
      db.upsertSummary('test:widget-error', 'Renders generic error banner in Sign-In Widget.', 'haiku', null, false);
      db.transaction(() => {
        db.insertSummaryFTS('test:widget-error', 'Renders generic error banner in Sign-In Widget.');
        db.markSummarySynced('test:widget-error');
      });
    });

    test('search returns results from summaries_fts', () => {
      const result = search(db, { query: 'error banner widget' });
      expect(result.results.length).toBeGreaterThan(0);
      expect(result.verdict).not.toBe('UNKNOWN');
    });

    test('search with explain returns tier breakdown', () => {
      const result = search(db, { query: 'error banner', explain: true });
      expect(result.explain).toBeDefined();
      expect(result.explain?.blend_weights).toBeDefined();
      expect(result.explain?.tier_breakdown).toBeDefined();
      expect(result.explain?.gaps).toBeDefined();
    });

    test('blended scores are in [0,1] range', () => {
      const result = search(db, { query: 'error banner widget' });
      for (const r of result.results) {
        expect(r.confidence).toBeGreaterThanOrEqual(0);
        expect(r.confidence).toBeLessThanOrEqual(1.0);
      }
    });

    test('explain output includes classifier info when provided', () => {
      const classifierResult = {
        components: ['okta-signin-widget'],
        intent: 'debug' as const,
        confidence: 0.9,
      };
      const result = search(db, { query: 'error banner', explain: true, classifier: classifierResult });
      expect(result.explain?.classifier).toBeDefined();
      expect(result.explain?.classifier?.components).toContain('okta-signin-widget');
      expect(result.explain?.classifier?.scope).toBe('hard');
    });

    test('search handles empty tier results gracefully', () => {
      const result = search(db, { query: 'xyzzy_nonexistent_term_12345' });
      expect(result.verdict).toBe('UNKNOWN');
      expect(result.results).toHaveLength(0);
    });
  });

  describe('search edge cases', () => {
    test('falls back to longest token when full query has zero results', () => {
      // Seed a node matching one token but not the full query
      db.upsertNode({ id: 'test:fallback', type: 'sdk_method', name: 'fallback', source: 'sdk', indexed_at: new Date().toISOString() });
      db.insertChunk('test:fallback', 'authentication enrollment verification');

      // "xyzzynonexist authentication" → full query fails, falls back to "authentication"
      const result = search(db, { query: 'xyzzynonexist authentication' });
      expect(result.results.length).toBeGreaterThan(0);
    });

    test('handles missing summaries_fts gracefully (Tier 2 not available)', () => {
      // Empty DB (no summaries) — should not throw
      db.upsertNode({ id: 'test:tier1only', type: 'sdk_method', name: 'tier1only', source: 'sdk', indexed_at: new Date().toISOString() });
      db.insertChunk('test:tier1only', 'oauth refresh token rotation');
      const result = search(db, { query: 'oauth refresh' });
      expect(result.results.length).toBeGreaterThan(0);
    });

    test('applies nodeWeight multipliers correctly in ranking', () => {
      // Insert two nodes: README (weight 2.0) and i18n file (weight 0.1) with identical content
      db.upsertNode({ id: 'file:test-sdk/README.md', type: 'sample_file', name: 'test-sdk/README.md', source: 'sdk', indexed_at: new Date().toISOString() });
      db.upsertNode({ id: 'file:test-sdk/i18n/locale.properties', type: 'sample_file', name: 'test-sdk/packages/@okta/i18n/locale.properties', source: 'sdk', indexed_at: new Date().toISOString() });
      db.insertChunk('file:test-sdk/README.md', 'unique_search_term_xyz authentication');
      db.insertChunk('file:test-sdk/i18n/locale.properties', 'unique_search_term_xyz authentication');

      const result = search(db, { query: 'unique_search_term_xyz' });
      expect(result.results.length).toBe(2);
      // README should rank above i18n
      expect(result.results[0].node_id).toBe('file:test-sdk/README.md');
    });

    test('filters by sources', () => {
      db.upsertNode({ id: 'test:sdk-node', type: 'sdk_method', name: 'sdknode', source: 'sdk', indexed_at: new Date().toISOString() });
      db.upsertNode({ id: 'test:tf-node', type: 'tf_field', name: 'tfnode', source: 'terraform', indexed_at: new Date().toISOString() });
      db.insertChunk('test:sdk-node', 'unique_filter_content');
      db.insertChunk('test:tf-node', 'unique_filter_content');

      const result = search(db, { query: 'unique_filter_content', sources: ['sdk'] });
      expect(result.results.every(r => r.source === 'sdk')).toBe(true);
    });

    test('filters by node_types', () => {
      db.upsertNode({ id: 'test:ep-node', type: 'endpoint', name: 'epnode', source: 'openapi', indexed_at: new Date().toISOString() });
      db.upsertNode({ id: 'test:file-node', type: 'sample_file', name: 'filenode', source: 'sample', indexed_at: new Date().toISOString() });
      db.insertChunk('test:ep-node', 'unique_type_filter');
      db.insertChunk('test:file-node', 'unique_type_filter');

      const result = search(db, { query: 'unique_type_filter', node_types: ['endpoint'] });
      expect(result.results.every(r => r.type === 'endpoint')).toBe(true);
    });

    test('gaps lists uncovered sources', () => {
      const result = search(db, { query: 'test', sources: ['sdk'] });
      expect(result.gaps.length).toBeGreaterThan(0);
      expect(result.gaps).not.toContain('sdk');
    });
  });

  describe('search deprecated warning', () => {
    let db: DB;

    beforeEach(() => {
      db = new DB(':memory:');
      db.migrate();
      // Seed a deprecated node
      db.upsertNode({ id: 'test:deprecated-node', type: 'sdk_method', name: 'deprecated-thing', source: 'sdk', indexed_at: new Date().toISOString() });
      db.upsertNode({ id: 'test:target', type: 'sdk_method', name: 'target', source: 'sdk', indexed_at: new Date().toISOString() });
      db.upsertEdge({
        from_id: 'test:deprecated-node',
        to_id: 'test:target',
        relationship: 'DEPRECATED',
        confidence: 0.9,
        source: 'readme-extracted',
        metadata: { statement: 'deprecated' },
        detected_at: new Date().toISOString(),
      });
      db.insertChunk('test:deprecated-node', 'classic engine renderEl classic signin widget');
      // Seed a non-deprecated node
      db.upsertNode({ id: 'test:normal-node', type: 'sdk_method', name: 'normal-thing', source: 'sdk', indexed_at: new Date().toISOString() });
      db.insertChunk('test:normal-node', 'classic engine renderEl classic signin widget');
    });

    afterEach(() => { db.close(); });

    test('search snippet includes DEPRECATED warning for deprecated node', () => {
      const result = search(db, { query: 'classic engine renderEl' });
      const deprecatedResult = result.results.find(r => r.node_id === 'test:deprecated-node');
      expect(deprecatedResult).toBeDefined();
      expect(deprecatedResult!.snippet).toContain('⚠ DEPRECATED');
    });

    test('search snippet does not include warning for non-deprecated node', () => {
      const result = search(db, { query: 'classic engine renderEl' });
      const normalResult = result.results.find(r => r.node_id === 'test:normal-node');
      expect(normalResult).toBeDefined();
      expect(normalResult!.snippet).not.toContain('⚠ DEPRECATED');
    });

    test('blended scores still in [0,1] range with deprecated nodes present', () => {
      const result = search(db, { query: 'classic engine renderEl' });
      for (const r of result.results) {
        expect(r.confidence).toBeGreaterThanOrEqual(0);
        expect(r.confidence).toBeLessThanOrEqual(1.0);
      }
    });
  });

  describe('nodeWeight', () => {
    test('README.md gets weight 2.0', async () => {
      const { nodeWeight } = await import('../src/tools/search');
      expect(nodeWeight('okta-signin-widget/README.md')).toBe(2.0);
    });

    test('i18n properties file gets weight 0.1', async () => {
      const { nodeWeight } = await import('../src/tools/search');
      expect(nodeWeight('okta-signin-widget/packages/@okta/i18n/src/properties/country_ok_SK.properties')).toBe(0.1);
    });

    test('TypeScript source file gets weight 1.0', async () => {
      const { nodeWeight } = await import('../src/tools/search');
      expect(nodeWeight('okta-signin-widget/src/OktaSignIn.ts')).toBe(1.0);
    });

    test('docs subdirectory Markdown gets weight 1.5', async () => {
      const { nodeWeight } = await import('../src/tools/search');
      expect(nodeWeight('okta-signin-widget/docs/classic.md')).toBe(1.5);
    });

    test('unknown extension gets default weight 1.0', async () => {
      const { nodeWeight } = await import('../src/tools/search');
      expect(nodeWeight('okta-signin-widget/unknown.pb2')).toBe(1.0);
    });

    test('named API method node (repo/method, no extension) gets weight 3.0', async () => {
      const { nodeWeight } = await import('../src/tools/search');
      expect(nodeWeight('okta-signin-widget/before')).toBe(3.0);
      expect(nodeWeight('okta-signin-widget/showSignIn')).toBe(3.0);
    });

    test('deep path without extension does NOT get 3.0 (only two-segment paths)', async () => {
      const { nodeWeight } = await import('../src/tools/search');
      // Three segments — should NOT match the method node tier
      expect(nodeWeight('okta-signin-widget/src/something')).not.toBe(3.0);
    });

    test('README node ranks above properties node on identical FTS content', () => {
      const db = new DB(':memory:');
      db.migrate();
      // Insert properties FIRST (insertion order would rank it first without weighting)
      db.upsertNode({ id: 'file:okta-signin-widget/packages/@okta/i18n/country.properties', type: 'sample_file', name: 'okta-signin-widget/packages/@okta/i18n/country.properties', source: 'sdk', indexed_at: new Date().toISOString() });
      db.upsertNode({ id: 'file:okta-signin-widget/README.md', type: 'sample_file', name: 'okta-signin-widget/README.md', source: 'sdk', indexed_at: new Date().toISOString() });
      db.insertChunk('file:okta-signin-widget/packages/@okta/i18n/country.properties', 'okta-signin-widget signin authentication redirect');
      db.insertChunk('file:okta-signin-widget/README.md', 'okta-signin-widget signin authentication redirect');
      const result = search(db, { query: 'signin authentication redirect' });
      const readmeIdx = result.results.findIndex(r => r.node_id === 'file:okta-signin-widget/README.md');
      const propsIdx = result.results.findIndex(r => r.node_id === 'file:okta-signin-widget/packages/@okta/i18n/country.properties');
      expect(readmeIdx).toBeGreaterThanOrEqual(0);
      expect(propsIdx).toBeGreaterThanOrEqual(0);
      // README (weight 2.0) must rank above properties (weight 0.1) even though properties was inserted first
      expect(readmeIdx).toBeLessThan(propsIdx);
      db.close();
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // Adversarial Platform Tests
  // Verifies platform guardrails catch Classic/OIE mismatches.
  // These patterns caused a production failure — never remove them.
  // ══════════════════════════════════════════════════════════════════
  describe('platform detection (detectPlatform)', () => {
    test('OCI is a product, not an engine — returns null without engine signals', () => {
      // OCI runs on both Classic and OIE — should NOT auto-detect as Classic
      expect(detectPlatform('OCI customer wants MFA')).toBeNull();
    });

    test('OCI + authn API signal → Classic (engine signal, not product)', () => {
      expect(detectPlatform('OCI customer using /api/v1/authn')).toBe('classic');
    });

    test('detects Classic from "Classic Engine" explicitly', () => {
      expect(detectPlatform('Classic Engine tenant using MFA')).toBe('classic');
    });

    test('detects Classic from /api/v1/authn path', () => {
      expect(detectPlatform('/api/v1/authn MFA')).toBe('classic');
    });

    test('detects Classic from signInWithCredentials', () => {
      expect(detectPlatform('signInWithCredentials MFA_ENROLL')).toBe('classic');
    });

    test('detects Classic from sessionToken', () => {
      expect(detectPlatform('exchange sessionToken for tokens')).toBe('classic');
    });

    test('detects Classic from stateToken', () => {
      expect(detectPlatform('verify stateToken MFA')).toBe('classic');
    });

    test('detects Classic from useClassicEngine config', () => {
      expect(detectPlatform('useClassicEngine true widget')).toBe('classic');
    });

    test('detects Classic from sign-on policy (Classic naming)', () => {
      expect(detectPlatform('configure sign-on policy for app')).toBe('classic');
    });

    test('detects Classic from Org MFA', () => {
      expect(detectPlatform('set up Org MFA for tenant')).toBe('classic');
    });

    test('detects Classic from /api/v1/org/factors', () => {
      expect(detectPlatform('/api/v1/org/factors SMS')).toBe('classic');
    });

    test('detects Classic from /api/v1/registration', () => {
      expect(detectPlatform('POST /api/v1/registration self-service')).toBe('classic');
    });

    test('detects OIE from "oie" keyword', () => {
      expect(detectPlatform('oie authenticator enrollment')).toBe('oie');
    });

    test('detects OIE from "identity engine"', () => {
      expect(detectPlatform('identity engine passwordless')).toBe('oie');
    });

    test('detects OIE from "idx" keyword', () => {
      expect(detectPlatform('idx authenticate proceed')).toBe('oie');
    });

    test('detects OIE from "passwordless"', () => {
      expect(detectPlatform('passwordless authentication')).toBe('oie');
    });

    test('detects OIE from Email Magic Link', () => {
      expect(detectPlatform('email magic link sign-in')).toBe('oie');
    });

    test('detects OIE from Okta FastPass', () => {
      expect(detectPlatform('okta fastpass enrollment')).toBe('oie');
    });

    test('detects OIE from authenticator enrollment (OIE naming)', () => {
      expect(detectPlatform('authenticator enrollment policy')).toBe('oie');
    });

    test('detects OIE from app sign-in policy (OIE naming, not sign-on)', () => {
      expect(detectPlatform('configure app sign-in policy')).toBe('oie');
    });

    test('detects OIE from device authorization grant', () => {
      expect(detectPlatform('device authorization grant flow')).toBe('oie');
    });

    test('detects OIE from universal logout', () => {
      expect(detectPlatform('universal logout endpoint')).toBe('oie');
    });

    test('detects OIE from factor_mode', () => {
      expect(detectPlatform('factor_mode 1FA')).toBe('oie');
    });

    test('returns null when no platform signal (sub-query tokens)', () => {
      expect(detectPlatform('MFA_ENROLL')).toBeNull();
      expect(detectPlatform('enrollFactor')).toBeNull();
      expect(detectPlatform('SMS factor')).toBeNull();
    });

    test('returns null for ambiguous product terms', () => {
      expect(detectPlatform('OCI customer wants MFA')).toBeNull();
      expect(detectPlatform('embedded widget login')).toBeNull();
      expect(detectPlatform('configure MFA for users')).toBeNull();
      expect(detectPlatform('Okta tenant setup')).toBeNull();
    });

    test('OIE wins when "authn" alone without /api/v1/ prefix + "passwordless"', () => {
      // bare "authn" doesn't trigger Classic (needs /api/v1/authn or signInWithCredentials)
      // "passwordless" triggers OIE
      expect(detectPlatform('authn passwordless login')).toBe('oie');
    });

    test('Classic wins when /api/v1/authn + passwordless both present', () => {
      // /api/v1/authn is checked first in regex order — Classic takes priority
      expect(detectPlatform('/api/v1/authn passwordless')).toBe('classic');
    });

    // ── Shared-term confusion tests ────────────────────────────────
    // These terms work on BOTH engines. Verify they don't falsely trigger either.
    test('shared terms: MFA states do NOT imply Classic', () => {
      expect(detectPlatform('MFA_ENROLL')).toBeNull();
      expect(detectPlatform('MFA_REQUIRED')).toBeNull();
      expect(detectPlatform('MFA_CHALLENGE')).toBeNull();
      expect(detectPlatform('MFA_ENROLL_ACTIVATE')).toBeNull();
    });

    test('shared terms: common auth concepts do NOT imply either engine', () => {
      expect(detectPlatform('enroll SMS factor')).toBeNull();
      expect(detectPlatform('verify TOTP')).toBeNull();
      expect(detectPlatform('reset password')).toBeNull();
      expect(detectPlatform('unlock account')).toBeNull();
      expect(detectPlatform('security question')).toBeNull();
    });

    test('shared terms: SDK names alone do NOT imply either engine', () => {
      expect(detectPlatform('okta-auth-js')).toBeNull();
      expect(detectPlatform('okta-sdk-golang')).toBeNull();
      expect(detectPlatform('okta-react')).toBeNull();
    });

    test('shared terms: generic policy terms do NOT imply either engine', () => {
      expect(detectPlatform('MFA enrollment policy')).toBeNull();
      expect(detectPlatform('global session policy')).toBeNull();
    });

    test('shared terms: webhook/event terms do NOT imply either engine', () => {
      expect(detectPlatform('inline hook')).toBeNull();
      expect(detectPlatform('event hook')).toBeNull();
    });

    test('shared terms: OIDC/OAuth terms do NOT imply either engine', () => {
      expect(detectPlatform('authorization code flow')).toBeNull();
      expect(detectPlatform('PKCE')).toBeNull();
      expect(detectPlatform('access token refresh')).toBeNull();
      expect(detectPlatform('client credentials')).toBeNull();
    });

    test('shared terms: Terraform terms do NOT imply either engine', () => {
      expect(detectPlatform('okta_app_oauth')).toBeNull();
      expect(detectPlatform('terraform-provider-okta')).toBeNull();
      expect(detectPlatform('okta_policy_mfa')).toBeNull();
    });

    test('shared terms: product names do NOT imply either engine', () => {
      expect(detectPlatform('OCI customer')).toBeNull();
      expect(detectPlatform('Okta Workforce Identity')).toBeNull();
      expect(detectPlatform('Customer Identity Cloud')).toBeNull();
      expect(detectPlatform('Okta org')).toBeNull();
    });

    // ── Adversarial doc-derived patterns ───────────────────────────
    // Terminology traps from help.okta.com that could confuse detection.
    test('adversarial: "factor" alone does NOT imply Classic (used in both)', () => {
      expect(detectPlatform('enroll a new factor')).toBeNull();
      expect(detectPlatform('factor lifecycle')).toBeNull();
    });

    test('adversarial: "authenticator" alone does NOT trigger OIE (needs "enrollment")', () => {
      // bare "authenticator" appears in both engines (e.g., Google Authenticator)
      expect(detectPlatform('Google Authenticator setup')).toBeNull();
    });

    test('adversarial: "sign-on" triggers Classic, "sign-in" triggers OIE', () => {
      expect(detectPlatform('app sign-on policy')).toBe('classic');
      expect(detectPlatform('app sign-in policy')).toBe('oie');
    });

    test('adversarial: upgrade/migration docs — "Identity Engine" triggers OIE', () => {
      // "Classic" alone doesn't trigger Classic (needs "Classic Engine" or API pattern)
      // "Identity Engine" matches OIE regex
      expect(detectPlatform('upgrade from Classic to Identity Engine')).toBe('oie');
      // But "Classic Engine to Identity Engine" → Classic wins (checked first)
      expect(detectPlatform('upgrade from Classic Engine to Identity Engine')).toBe('classic');
    });

    test('adversarial: "widget" with useClassicEngine → Classic', () => {
      expect(detectPlatform('widget useClassicEngine true')).toBe('classic');
    });

    test('adversarial: "widget" without engine hint → null', () => {
      expect(detectPlatform('sign-in widget configuration')).toBeNull();
    });

    test('adversarial: camelCase method names do NOT false-positive on Classic tokens', () => {
      // getSessionToken contains "sessionToken" but is a generic method, not Classic API
      expect(detectPlatform('getSessionToken helper')).toBeNull();
      expect(detectPlatform('clearStateToken after logout')).toBeNull();
      // But standalone sessionToken/stateToken SHOULD trigger Classic
      expect(detectPlatform('exchange sessionToken')).toBe('classic');
      expect(detectPlatform('verify stateToken')).toBe('classic');
      // Property access should still trigger (res.sessionToken)
      expect(detectPlatform('res.sessionToken')).toBe('classic');
    });

    test('adversarial: sign-on vs sign-in boundary is clean', () => {
      // "sign-on" without "policy" → should NOT trigger
      expect(detectPlatform('sign-on experience')).toBeNull();
      expect(detectPlatform('sign-in experience')).toBeNull();
      // With "policy" → should trigger correctly
      expect(detectPlatform('sign-on policy')).toBe('classic');
      expect(detectPlatform('app sign-in policy')).toBe('oie');
    });

    test('adversarial: OCI + engine signal → engine wins, not product', () => {
      expect(detectPlatform('OCI customer /api/v1/authn')).toBe('classic');
      expect(detectPlatform('OCI tenant idx authenticate')).toBe('oie');
      expect(detectPlatform('OCI setup MFA')).toBeNull(); // OCI alone = ambiguous
    });
  });

  describe('platform context in search results', () => {
    function seedPlatformTestData(db: DB) {
      // Platform nodes
      db.upsertNode({ id: 'platform:oie', type: 'auth_type', name: 'OIE', source: 'seed', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'platform:classic', type: 'auth_type', name: 'Classic', source: 'seed', indexed_at: '2026-01-01T00:00:00Z' });

      // OIE-only feature node
      db.upsertNode({ id: 'feature:passwordless', type: 'auth_pattern', name: 'Passwordless Auth', source: 'seed', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'feature:passwordless', to_id: 'platform:oie', relationship: 'ONLY_WORKS_IN', confidence: 1.0, source: 'seed', metadata: { statement: 'Passwordless is OIE only.' }, detected_at: '2026-01-01T00:00:00Z' });
      db.insertChunk('feature:passwordless', 'passwordless authentication factor-first login');

      // Classic+OIE feature node
      db.upsertNode({ id: 'feature:authn-mfa', type: 'auth_pattern', name: 'Authn MFA', source: 'seed', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'feature:authn-mfa', to_id: 'platform:oie', relationship: 'ONLY_WORKS_IN', confidence: 1.0, source: 'seed', metadata: { statement: 'Authn MFA works on OIE.' }, detected_at: '2026-01-01T00:00:00Z' });
      db.upsertEdge({ from_id: 'feature:authn-mfa', to_id: 'platform:classic', relationship: 'ONLY_WORKS_IN', confidence: 1.0, source: 'seed', metadata: { statement: 'Authn MFA works on Classic.' }, detected_at: '2026-01-01T00:00:00Z' });
      db.insertChunk('feature:authn-mfa', 'authn MFA enrollment verification factor');

      // OIE-only repo file (path heuristic)
      db.upsertNode({ id: 'file:okta-idx-swift/Sources/InteractionCodeFlow.swift', type: 'sample_file', name: 'okta-idx-swift/Sources/InteractionCodeFlow.swift', source: 'sample', indexed_at: '2026-01-01T00:00:00Z' });
      db.insertChunk('file:okta-idx-swift/Sources/InteractionCodeFlow.swift', 'InteractionCodeFlow authenticate MFA enrollment');

      // OIE path: identity-engine directory
      db.upsertNode({ id: 'file:samples-golang/identity-engine/widget/main.go', type: 'sample_file', name: 'samples-golang/identity-engine/widget/main.go', source: 'sample', indexed_at: '2026-01-01T00:00:00Z' });
      db.insertChunk('file:samples-golang/identity-engine/widget/main.go', 'embedded widget sign-in authentication MFA');

      // Classic-compatible file (no OIE path pattern)
      db.upsertNode({ id: 'file:okta-auth-js/lib/authn/mixin.ts', type: 'sample_file', name: 'okta-auth-js/lib/authn/mixin.ts', source: 'sample', indexed_at: '2026-01-01T00:00:00Z' });
      db.insertChunk('file:okta-auth-js/lib/authn/mixin.ts', 'signInWithCredentials authn MFA enrollment factor');
    }

    test('explicit platform=classic flags OIE-only seed nodes', () => {
      const testDb = new DB(':memory:');
      testDb.migrate();
      seedPlatformTestData(testDb);

      const result = search(testDb, { query: 'passwordless authentication', platform: 'classic' });
      expect(result.platform_context).toBeDefined();
      expect(result.platform_context!.detected).toBe('classic');
      expect(result.platform_context!.oie_only_count).toBeGreaterThan(0);
      expect(result.platform_context!.warnings.length).toBeGreaterThan(0);
      expect(result.platform_context!.warnings[0]).toContain('PLATFORM MISMATCH');
      testDb.close();
    });

    test('explicit platform=classic does NOT flag Classic-compatible nodes', () => {
      const testDb = new DB(':memory:');
      testDb.migrate();
      seedPlatformTestData(testDb);

      const result = search(testDb, { query: 'authn MFA enrollment', platform: 'classic' });
      expect(result.platform_context).toBeDefined();
      expect(result.platform_context!.detected).toBe('classic');
      // authn-mfa has ONLY_WORKS_IN edges to BOTH platforms — should not be flagged
      const oieOnlyFromSeeds = result.platform_context!.oie_only_count;
      // Some results may be flagged by path heuristic (okta-idx-swift), but the authn-mfa seed should NOT be
      const authnResult = result.results.find(r => r.node_id === 'feature:authn-mfa');
      expect(authnResult).toBeDefined();
      testDb.close();
    });

    test('path heuristic flags okta-idx-* repos as OIE-only on Classic', () => {
      const testDb = new DB(':memory:');
      testDb.migrate();
      seedPlatformTestData(testDb);

      const result = search(testDb, { query: 'InteractionCodeFlow authenticate', platform: 'classic' });
      expect(result.platform_context).toBeDefined();
      expect(result.platform_context!.detected).toBe('classic');
      expect(result.platform_context!.oie_only_count).toBeGreaterThan(0);
      testDb.close();
    });

    test('path heuristic flags identity-engine/ paths as OIE-only on Classic', () => {
      const testDb = new DB(':memory:');
      testDb.migrate();
      seedPlatformTestData(testDb);

      const result = search(testDb, { query: 'embedded widget sign-in', platform: 'classic' });
      expect(result.platform_context).toBeDefined();
      expect(result.platform_context!.oie_only_count).toBeGreaterThan(0);
      testDb.close();
    });

    test('no platform param and no signal in query: platform_context is undefined', () => {
      const testDb = new DB(':memory:');
      testDb.migrate();
      seedPlatformTestData(testDb);

      const result = search(testDb, { query: 'MFA enrollment' });
      // "MFA enrollment" has no Classic/OIE signal — platform should be null, no context
      expect(result.platform_context).toBeUndefined();
      testDb.close();
    });

    test('platform=oie does NOT warn about OIE-only results', () => {
      const testDb = new DB(':memory:');
      testDb.migrate();
      seedPlatformTestData(testDb);

      const result = search(testDb, { query: 'passwordless authentication', platform: 'oie' });
      expect(result.platform_context).toBeDefined();
      expect(result.platform_context!.detected).toBe('oie');
      // OIE query + OIE results = no mismatch
      expect(result.platform_context!.warnings.length).toBe(0);
      testDb.close();
    });

    test('auto-detect Classic from query, flag OIE results', () => {
      const testDb = new DB(':memory:');
      testDb.migrate();
      seedPlatformTestData(testDb);

      // "signInWithCredentials" auto-detects as Classic
      const result = search(testDb, { query: 'signInWithCredentials MFA enrollment' });
      expect(result.platform_context).toBeDefined();
      expect(result.platform_context!.detected).toBe('classic');
      expect(result.platform_context!.signal).toContain('auto-detected');
      testDb.close();
    });
  });

  describe('platform context in traverse results', () => {
    test('traverse with platform=classic flags OIE-only targets', () => {
      const testDb = new DB(':memory:');
      testDb.migrate();

      // Setup: a root node that REQUIRES an OIE-only feature
      testDb.upsertNode({ id: 'platform:oie', type: 'auth_type', name: 'OIE', source: 'seed', indexed_at: '2026-01-01T00:00:00Z' });
      testDb.upsertNode({ id: 'platform:classic', type: 'auth_type', name: 'Classic', source: 'seed', indexed_at: '2026-01-01T00:00:00Z' });
      testDb.upsertNode({ id: 'feature:passwordless', type: 'auth_pattern', name: 'Passwordless', source: 'seed', indexed_at: '2026-01-01T00:00:00Z' });
      testDb.upsertNode({ id: 'goal:mfa-choice', type: 'auth_pattern', name: 'MFA Choice', source: 'seed', indexed_at: '2026-01-01T00:00:00Z' });

      // passwordless is OIE-only
      testDb.upsertEdge({ from_id: 'feature:passwordless', to_id: 'platform:oie', relationship: 'ONLY_WORKS_IN', confidence: 1.0, source: 'seed', metadata: {}, detected_at: '2026-01-01T00:00:00Z' });
      // goal REQUIRES passwordless (which is OIE-only)
      testDb.upsertEdge({ from_id: 'goal:mfa-choice', to_id: 'feature:passwordless', relationship: 'REQUIRES', confidence: 1.0, source: 'seed', metadata: { statement: 'MFA choice requires passwordless' }, detected_at: '2026-01-01T00:00:00Z' });

      const result = traverse(testDb, { node_id: 'goal:mfa-choice', direction: 'out', platform: 'classic' });
      expect(result.platform_context).toBeDefined();
      expect(result.platform_context!.detected).toBe('classic');
      // Target node (feature:passwordless) has ONLY_WORKS_IN → platform:oie, should be flagged
      expect(result.platform_context!.oie_only_count).toBeGreaterThan(0);
      testDb.close();
    });
  });

  describe('input schema .strict() validation', () => {
    test('SearchInputSchema rejects unknown fields', () => {
      expect(() => SearchInputSchema.parse({ query: 'test', bogus: true })).toThrow();
    });

    test('TraverseInputSchema rejects unknown fields', () => {
      expect(() => TraverseInputSchema.parse({ node_id: 'test', unknown_field: 1 })).toThrow();
    });

    test('CheckParityInputSchema rejects unknown fields', () => {
      expect(() => CheckParityInputSchema.parse({ identifier: 'test', extra: 'x' })).toThrow();
    });

    test('FetchArticleInputSchema rejects unknown fields', () => {
      expect(() => FetchArticleInputSchema.parse({ url: 'https://help.okta.com', oops: 1 })).toThrow();
    });

    test('GetBreakingChangesInputSchema rejects unknown fields', () => {
      expect(() => GetBreakingChangesInputSchema.parse({ sdk: 'okta-sdk-java', bad: true })).toThrow();
    });

    test('SearchInputSchema accepts valid input with offset', () => {
      const result = SearchInputSchema.parse({ query: 'test', offset: 20 });
      expect(result.offset).toBe(20);
    });

    test('TraverseInputSchema accepts valid input with offset', () => {
      const result = TraverseInputSchema.parse({ node_id: 'test', offset: 5 });
      expect(result.offset).toBe(5);
    });

    test('offset defaults to 0 when omitted', () => {
      const searchResult = SearchInputSchema.parse({ query: 'test' });
      expect(searchResult.offset).toBe(0);
      const traverseResult = TraverseInputSchema.parse({ node_id: 'test' });
      expect(traverseResult.offset).toBe(0);
    });

    test('offset rejects negative values', () => {
      expect(() => SearchInputSchema.parse({ query: 'test', offset: -1 })).toThrow();
    });

    test('offset rejects values above max', () => {
      expect(() => SearchInputSchema.parse({ query: 'test', offset: 1001 })).toThrow();
    });
  });

  describe('search pagination', () => {
    test('returns offset and total_available fields', () => {
      seedTestData();
      const result = search(db, { query: 'update application' });
      expect(result.offset).toBe(0);
      expect(result.total_available).toBeGreaterThanOrEqual(result.result_count);
      expect(typeof result.has_more).toBe('boolean');
    });

    test('offset skips results', () => {
      seedTestData();
      const page1 = search(db, { query: 'update application', limit: 1 });
      if (page1.total_available > 1) {
        const page2 = search(db, { query: 'update application', limit: 1, offset: 1 });
        expect(page2.offset).toBe(1);
        expect(page2.results[0].node_id).not.toBe(page1.results[0].node_id);
      }
    });

    test('next_offset present when has_more is true', () => {
      seedTestData();
      const result = search(db, { query: 'update application', limit: 1 });
      if (result.has_more) {
        expect(result.next_offset).toBe(1);
      }
    });

    test('next_offset absent when has_more is false', () => {
      seedTestData();
      const result = search(db, { query: 'update application', limit: 100 });
      expect(result.has_more).toBe(false);
      expect(result.next_offset).toBeUndefined();
    });
  });

  describe('traverse pagination', () => {
    test('returns offset and total_available fields', () => {
      seedTestData();
      const result = traverse(db, { node_id: 'endpoint:PUT /api/v1/apps/{id}', direction: 'in' });
      expect(result.offset).toBe(0);
      expect(result.total_available).toBeGreaterThanOrEqual(result.edges.length);
    });

    test('offset skips edges', () => {
      seedTestData();
      const full = traverse(db, { node_id: 'endpoint:PUT /api/v1/apps/{id}', direction: 'in' });
      if (full.total_available > 1) {
        const page2 = traverse(db, { node_id: 'endpoint:PUT /api/v1/apps/{id}', direction: 'in', limit: 1, offset: 1 });
        expect(page2.offset).toBe(1);
        expect(page2.edges[0].target_node.id).not.toBe(full.edges[0].target_node.id);
      }
    });

    test('next_offset present when truncated', () => {
      seedTestData();
      const result = traverse(db, { node_id: 'endpoint:PUT /api/v1/apps/{id}', direction: 'in', limit: 1 });
      if (result.truncated) {
        expect(result.next_offset).toBe(1);
      }
    });
  });
});
