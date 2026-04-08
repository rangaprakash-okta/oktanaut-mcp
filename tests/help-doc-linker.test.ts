/**
 * Tests for help-doc-linker.ts — linking orphan help_doc nodes to endpoints via topic keywords.
 *
 * Uses a temp DB with seeded nodes to verify:
 * - Help docs are linked to matching endpoints by topic
 * - Confidence is 0.65 for keyword matches
 * - Edges are idempotent (upsertEdge)
 * - Edge direction is correct (endpoint → help_doc via DOCUMENTED_BY)
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { rmSync, mkdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { DB } from '../src/db';
import { linkHelpDocs } from '../src/parsers/help-doc-linker';

const TEST_DIR = join(tmpdir(), `oktanaut-help-doc-linker-test-${process.pid}`);
const TEST_DB_PATH = join(TEST_DIR, 'test.db');

let db: DB;

describe('help-doc-linker', () => {
  beforeEach(() => {
    mkdirSync(TEST_DIR, { recursive: true });
    db = new DB(TEST_DB_PATH);
    db.migrate();
  });

  afterEach(() => {
    db.close();
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
  });

  test('links help doc about apps to /api/v1/apps endpoint', () => {
    // Create endpoint node
    db.upsertNode({
      id: 'endpoint:GET /api/v1/apps',
      type: 'endpoint',
      name: 'GET /api/v1/apps',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });

    // Create help doc about applications
    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/applications',
      type: 'help_doc',
      name: 'How to manage Okta applications',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    const result = linkHelpDocs(db);

    expect(result.edgesAdded).toBeGreaterThan(0);

    // Verify edge was created with correct direction
    const edges = db.getEdgesFrom('endpoint:GET /api/v1/apps', 'DOCUMENTED_BY');
    expect(edges.length).toBeGreaterThan(0);
    expect(edges[0]!.to_id).toBe('file:okta-developer-docs/docs/guides/applications');
    expect(edges[0]!.confidence).toBe(0.65);
    expect(edges[0]!.source).toBe('help-doc-linker');
  });

  test('links help doc about users to /api/v1/users endpoint', () => {
    db.upsertNode({
      id: 'endpoint:GET /api/v1/users',
      type: 'endpoint',
      name: 'GET /api/v1/users',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/users-overview',
      type: 'help_doc',
      name: 'Okta user profile management',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    const result = linkHelpDocs(db);

    expect(result.edgesAdded).toBeGreaterThan(0);

    const edges = db.getEdgesFrom('endpoint:GET /api/v1/users', 'DOCUMENTED_BY');
    expect(edges.length).toBeGreaterThan(0);
    expect(edges[0]!.to_id).toBe('file:okta-developer-docs/docs/guides/users-overview');
  });

  test('does not create edges for unmatched topics', () => {
    db.upsertNode({
      id: 'endpoint:GET /api/v1/apps',
      type: 'endpoint',
      name: 'GET /api/v1/apps',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/random-topic',
      type: 'help_doc',
      name: 'Random documentation about something unrelated',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    const result = linkHelpDocs(db);

    // Should not create any edges for non-matching topics
    expect(result.edgesAdded).toBe(0);
  });

  test('is idempotent — running twice produces same edge count', () => {
    db.upsertNode({
      id: 'endpoint:GET /api/v1/groups',
      type: 'endpoint',
      name: 'GET /api/v1/groups',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/groups',
      type: 'help_doc',
      name: 'Okta group management and directory groups',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    const result1 = linkHelpDocs(db);
    const result2 = linkHelpDocs(db);

    expect(result1.edgesAdded).toBe(result2.edgesAdded);

    // Query to verify edge count
    const edges = db.getEdgesFrom('endpoint:GET /api/v1/groups', 'DOCUMENTED_BY');
    expect(edges.length).toBe(result1.edgesAdded);
  });

  test('links multiple help docs to the same endpoint', () => {
    db.upsertNode({
      id: 'endpoint:GET /api/v1/policies',
      type: 'endpoint',
      name: 'GET /api/v1/policies',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });

    // Two different help docs about policies
    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/policies-1',
      type: 'help_doc',
      name: 'Policy configuration guide',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/policies-2',
      type: 'help_doc',
      name: 'Advanced policy matching',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    const result = linkHelpDocs(db);

    // Should create edges for both
    expect(result.edgesAdded).toBeGreaterThanOrEqual(2);

    const edges = db.getEdgesFrom('endpoint:GET /api/v1/policies', 'DOCUMENTED_BY');
    expect(edges.length).toBeGreaterThanOrEqual(2);
  });

  test('handles help_docs with no matching endpoints gracefully', () => {
    // Create help doc but no endpoint
    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/policy-guide',
      type: 'help_doc',
      name: 'Policy management and configuration',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    // Should not crash
    const result = linkHelpDocs(db);

    // Edge count might be 0 if no endpoints exist, but should complete
    expect(result.edgesAdded).toBeGreaterThanOrEqual(0);
  });

  // --- Cross-reference detection tests ---

  test('creates EXPLAINED_BY edge for cross-referenced help docs', () => {
    const sourceId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/reference/okta-expression-language/index.md';
    const targetId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/reference/okta-expression-language-in-identity-engine/index.md';

    db.upsertNode({
      id: sourceId,
      type: 'help_doc',
      name: 'Expression Language overview',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: targetId,
      type: 'help_doc',
      name: 'Expression Language in Identity Engine',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    // Source doc chunk contains a link to the target doc
    db.insertChunk(
      sourceId,
      'Use the features of /docs/reference/okta-expression-language-in-identity-engine/ for federated claims.'
    );

    const result = linkHelpDocs(db);

    expect(result.crossRefEdgesAdded).toBeGreaterThan(0);

    const edges = db.getEdgesFrom(sourceId, 'EXPLAINED_BY');
    expect(edges.length).toBeGreaterThan(0);
    expect(edges[0]!.to_id).toBe(targetId);
    expect(edges[0]!.confidence).toBe(0.75);
    expect(edges[0]!.source).toBe('help-doc-linker');
  });

  test('extracts multiple cross-references from a single doc', () => {
    const sourceId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/federated-claims/index.md';
    const target1Id = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/reference/okta-expression-language/index.md';
    const target2Id = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/concepts/oauth-claims/index.md';

    db.upsertNode({ id: sourceId, type: 'help_doc', name: 'Federated claims', source: 'help-doc', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: target1Id, type: 'help_doc', name: 'Expression Language', source: 'help-doc', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: target2Id, type: 'help_doc', name: 'OAuth Claims', source: 'help-doc', indexed_at: new Date().toISOString() });

    db.insertChunk(
      sourceId,
      'See /docs/reference/okta-expression-language/ for syntax. Also /docs/concepts/oauth-claims/ for comparison.'
    );

    const result = linkHelpDocs(db);

    const edges = db.getEdgesFrom(sourceId, 'EXPLAINED_BY');
    expect(edges.length).toBeGreaterThanOrEqual(2);
  });

  test('does not create self-referencing EXPLAINED_BY edges', () => {
    const docId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/reference/okta-expression-language/index.md';

    db.upsertNode({ id: docId, type: 'help_doc', name: 'Expression Language', source: 'help-doc', indexed_at: new Date().toISOString() });

    // Chunk references itself
    db.insertChunk(docId, 'See also /docs/reference/okta-expression-language/ for more details.');

    const result = linkHelpDocs(db);

    const edges = db.getEdgesFrom(docId, 'EXPLAINED_BY');
    expect(edges.length).toBe(0);
  });

  test('skips non-existent cross-reference targets without crashing', () => {
    const docId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/some-guide/index.md';

    db.upsertNode({ id: docId, type: 'help_doc', name: 'Some guide', source: 'help-doc', indexed_at: new Date().toISOString() });

    // Chunk references a page that doesn't exist as a node
    db.insertChunk(docId, 'See /docs/guides/nonexistent-page/ for details.');

    // Should not crash
    const result = linkHelpDocs(db);
    expect(result.crossRefEdgesAdded).toBe(0);
  });

  test('cross-reference edges are idempotent', () => {
    const sourceId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/doc-a/index.md';
    const targetId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/doc-b/index.md';

    db.upsertNode({ id: sourceId, type: 'help_doc', name: 'Doc A', source: 'help-doc', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: targetId, type: 'help_doc', name: 'Doc B', source: 'help-doc', indexed_at: new Date().toISOString() });

    db.insertChunk(sourceId, 'See /docs/guides/doc-b/ for details.');

    const result1 = linkHelpDocs(db);
    const result2 = linkHelpDocs(db);

    expect(result1.crossRefEdgesAdded).toBe(result2.crossRefEdgesAdded);

    const edges = db.getEdgesFrom(sourceId, 'EXPLAINED_BY');
    expect(edges.length).toBe(1);
  });

  test('federated-claim topic matches apps endpoints', () => {
    db.upsertNode({
      id: 'endpoint:GET /api/v1/apps/{appId}/federated-claims',
      type: 'endpoint',
      name: 'GET /api/v1/apps/{appId}/federated-claims',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/federated-claim-config',
      type: 'help_doc',
      name: 'How to configure federated-claim expressions',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    const result = linkHelpDocs(db);

    expect(result.edgesAdded).toBeGreaterThan(0);
    const edges = db.getEdgesFrom('endpoint:GET /api/v1/apps/{appId}/federated-claims', 'DOCUMENTED_BY');
    expect(edges.length).toBeGreaterThan(0);
  });

  test('claim topic matches authorizationServers endpoints', () => {
    db.upsertNode({
      id: 'endpoint:GET /api/v1/authorizationServers/{id}/claims',
      type: 'endpoint',
      name: 'GET /api/v1/authorizationServers/{id}/claims',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/oauth-claims',
      type: 'help_doc',
      name: 'OAuth claim configuration',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    const result = linkHelpDocs(db);

    expect(result.edgesAdded).toBeGreaterThan(0);
  });

  // --- StackSnippet INCLUDES edge tests ---

  test('creates INCLUDES edge from guide index to StackSnippet file', () => {
    const parentId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/oie-embedded-sdk-use-case-new-user-activation/main/index.md';
    const snippetId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/oie-embedded-sdk-use-case-new-user-activation/main/nodeexpress/proxymodelredeemactivationtokenstep.md';

    db.upsertNode({ id: parentId, type: 'help_doc', name: 'New user activation', source: 'help-doc', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: snippetId, type: 'help_doc', name: 'Proxy model redeem step', source: 'help-doc', indexed_at: new Date().toISOString() });

    db.insertChunk(parentId, '<StackSnippet snippet="proxymodelredeemactivationtokenstep" />');

    const result = linkHelpDocs(db);

    expect(result.snippetEdgesAdded).toBeGreaterThan(0);

    const edges = db.getEdgesFrom(parentId, 'INCLUDES');
    expect(edges.length).toBeGreaterThan(0);
    expect(edges[0]!.to_id).toBe(snippetId);
    expect(edges[0]!.confidence).toBe(0.95);
    expect(edges[0]!.source).toBe('help-doc-linker');
  });

  test('creates INCLUDES edges for inline StackSnippets', () => {
    const parentId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/oie-activation/main/index.md';
    const snippetId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/oie-activation/main/nodeexpress/samplecode.md';

    db.upsertNode({ id: parentId, type: 'help_doc', name: 'Activation guide', source: 'help-doc', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: snippetId, type: 'help_doc', name: 'Sample code', source: 'help-doc', indexed_at: new Date().toISOString() });

    db.insertChunk(parentId, 'See the <StackSnippet snippet="samplecode" inline /> for examples.');

    const result = linkHelpDocs(db);

    expect(result.snippetEdgesAdded).toBeGreaterThan(0);
    const edges = db.getEdgesFrom(parentId, 'INCLUDES');
    expect(edges.length).toBeGreaterThan(0);
    expect(edges[0]!.to_id).toBe(snippetId);
  });

  test('does not create INCLUDES edge when snippet file is in a different guide', () => {
    const parentId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/guide-a/main/index.md';
    const wrongSnippetId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/guide-b/main/nodeexpress/mystep.md';

    db.upsertNode({ id: parentId, type: 'help_doc', name: 'Guide A', source: 'help-doc', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: wrongSnippetId, type: 'help_doc', name: 'My step in guide B', source: 'help-doc', indexed_at: new Date().toISOString() });

    db.insertChunk(parentId, '<StackSnippet snippet="mystep" />');

    const result = linkHelpDocs(db);

    // Snippet is in guide-b, parent is in guide-a — no edge should be created
    const edges = db.getEdgesFrom(parentId, 'INCLUDES');
    expect(edges.length).toBe(0);
  });

  test('INCLUDES edges are idempotent', () => {
    const parentId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/oie-guide/main/index.md';
    const snippetId = 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/oie-guide/main/nodeexpress/completestep.md';

    db.upsertNode({ id: parentId, type: 'help_doc', name: 'Guide index', source: 'help-doc', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: snippetId, type: 'help_doc', name: 'Complete step', source: 'help-doc', indexed_at: new Date().toISOString() });

    db.insertChunk(parentId, '<StackSnippet snippet="completestep" />');

    const result1 = linkHelpDocs(db);
    const result2 = linkHelpDocs(db);

    expect(result1.snippetEdgesAdded).toBe(result2.snippetEdgesAdded);

    const edges = db.getEdgesFrom(parentId, 'INCLUDES');
    expect(edges.length).toBe(1);
  });

  // --- Existing tests ---

  test('extracts endpoint paths correctly from endpoint names', () => {
    db.upsertNode({
      id: 'endpoint:POST /api/v1/apps/{appId}/users',
      type: 'endpoint',
      name: 'POST /api/v1/apps/{appId}/users',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/applications',
      type: 'help_doc',
      name: 'Application management',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    const result = linkHelpDocs(db);

    // Should create edge even though endpoint path is more specific
    expect(result.edgesAdded).toBeGreaterThan(0);

    const edges = db.getEdgesFrom('endpoint:POST /api/v1/apps/{appId}/users', 'DOCUMENTED_BY');
    expect(edges.length).toBeGreaterThan(0);
  });

  test('retracts stale DOCUMENTED_BY edge after doc is renamed to unrelated topic', () => {
    db.upsertNode({
      id: 'endpoint:GET /api/v1/users',
      type: 'endpoint',
      name: 'GET /api/v1/users',
      source: 'openapi',
      indexed_at: new Date().toISOString(),
    });

    // First run: user-related doc → DOCUMENTED_BY edge created
    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/user-management',
      type: 'help_doc',
      name: 'User management guide',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    linkHelpDocs(db);

    const edgesBefore = db.getEdgesFrom('endpoint:GET /api/v1/users', 'DOCUMENTED_BY');
    expect(edgesBefore.length).toBeGreaterThan(0);

    // Rename doc to unrelated topic — remove old node, insert renamed one
    db.deleteNodeCascade('file:okta-developer-docs/docs/guides/user-management');
    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/brand-customization',
      type: 'help_doc',
      name: 'Brand customization guide',
      source: 'help-doc',
      indexed_at: new Date().toISOString(),
    });

    linkHelpDocs(db);

    // Stale edge to the old user doc should be gone
    const edgesAfter = db.getEdgesFrom('endpoint:GET /api/v1/users', 'DOCUMENTED_BY');
    expect(edgesAfter.length).toBe(0);
  });

  test('re-derives linker edges for docs beyond the old hidden cap', () => {
    const now = new Date().toISOString();

    db.upsertNode({
      id: 'endpoint:GET /api/v1/users',
      type: 'endpoint',
      name: 'GET /api/v1/users',
      source: 'openapi',
      indexed_at: now,
    });

    for (let i = 0; i < 5000; i++) {
      db.upsertNode({
        id: `file:okta-developer-docs/docs/guides/noise-${String(i).padStart(4, '0')}`,
        type: 'help_doc',
        name: `Noise doc ${i}`,
        source: 'help-doc',
        indexed_at: now,
      });
    }

    db.upsertNode({
      id: 'file:okta-developer-docs/docs/guides/users-tail',
      type: 'help_doc',
      name: 'User management guide',
      source: 'help-doc',
      indexed_at: now,
    });

    const result = linkHelpDocs(db);

    expect(result.edgesAdded).toBeGreaterThan(0);
    const edges = db.getEdgesFrom('endpoint:GET /api/v1/users', 'DOCUMENTED_BY')
      .filter(edge => edge.to_id === 'file:okta-developer-docs/docs/guides/users-tail');
    expect(edges).toHaveLength(1);
  });
});
