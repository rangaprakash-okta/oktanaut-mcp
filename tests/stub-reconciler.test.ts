/**
 * Tests for stub-reconciler.ts — bridging seed stub nodes to indexed file nodes.
 *
 * Verifies:
 * - SAME_AS edges created when stub has canonical_file and file node exists
 * - Warning logged when canonical file node is not indexed
 * - Stubs without canonical_file metadata are skipped
 * - Edges are bidirectional
 * - Idempotent (safe to call twice)
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { rmSync, mkdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { DB } from '../src/db';
import { reconcileStubNodes } from '../src/parsers/stub-reconciler';

const TEST_DIR = join(tmpdir(), `oktanaut-stub-reconciler-test-${process.pid}`);
const TEST_DB_PATH = join(TEST_DIR, 'test.db');

let db: DB;

describe('stub-reconciler', () => {
  beforeEach(() => {
    mkdirSync(TEST_DIR, { recursive: true });
    db = new DB(TEST_DB_PATH);
    db.migrate();
  });

  afterEach(() => {
    db.close();
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
  });

  test('creates SAME_AS edges when stub and file node both exist', () => {
    const now = new Date().toISOString();

    // Create stub node with canonical_file
    db.upsertNode({
      id: 'el:federated-claims',
      type: 'auth_pattern',
      name: 'Federated Claims Expression Context',
      source: 'seed',
      indexed_at: now,
      metadata: { canonical_file: 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/federated-claims/main/index.md' },
    });

    // Create the corresponding file node
    db.upsertNode({
      id: 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/federated-claims/main/index.md',
      type: 'help_doc',
      name: 'Federated claims guide',
      source: 'help-doc',
      indexed_at: now,
    });

    const result = reconcileStubNodes(db);

    expect(result.bridgesCreated).toBe(1);
    expect(result.warnings).toHaveLength(0);

    // Verify bidirectional edges
    const outEdges = db.getEdgesFrom('el:federated-claims', 'SAME_AS');
    expect(outEdges).toHaveLength(1);
    expect(outEdges[0].to_id).toBe('file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/federated-claims/main/index.md');
    expect(outEdges[0].confidence).toBe(0.95);

    const inEdges = db.getEdgesFrom('file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/federated-claims/main/index.md', 'SAME_AS');
    expect(inEdges).toHaveLength(1);
    expect(inEdges[0].to_id).toBe('el:federated-claims');
  });

  test('warns when canonical file node is not indexed', () => {
    const now = new Date().toISOString();

    // Create stub node with canonical_file — but no corresponding file node
    db.upsertNode({
      id: 'el:ie-expression-language',
      type: 'help_doc',
      name: 'Identity Engine Expression Language',
      source: 'seed',
      indexed_at: now,
      metadata: { canonical_file: 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/reference/okta-expression-language-in-identity-engine/index.md' },
    });

    const result = reconcileStubNodes(db);

    expect(result.bridgesCreated).toBe(0);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('canonical file not indexed');
  });

  test('skips stubs without canonical_file metadata', () => {
    const now = new Date().toISOString();

    // Create stub node WITHOUT canonical_file
    db.upsertNode({
      id: 'widget:sign-in-widget',
      type: 'sample_file',
      name: 'Okta Sign-In Widget',
      source: 'seed',
      indexed_at: now,
    });

    const result = reconcileStubNodes(db);

    expect(result.bridgesCreated).toBe(0);
    expect(result.warnings).toHaveLength(0);
  });

  test('is idempotent — safe to call twice', () => {
    const now = new Date().toISOString();

    db.upsertNode({
      id: 'el:federated-claims',
      type: 'auth_pattern',
      name: 'Federated Claims Expression Context',
      source: 'seed',
      indexed_at: now,
      metadata: { canonical_file: 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/federated-claims/main/index.md' },
    });
    db.upsertNode({
      id: 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/federated-claims/main/index.md',
      type: 'help_doc',
      name: 'Federated claims guide',
      source: 'help-doc',
      indexed_at: now,
    });

    const result1 = reconcileStubNodes(db);
    const result2 = reconcileStubNodes(db);

    expect(result1.bridgesCreated).toBe(1);
    expect(result2.bridgesCreated).toBe(1); // upsertEdge is idempotent

    // Should still have exactly 1 SAME_AS edge per direction (not duplicated)
    const edges = db.getEdgesFrom('el:federated-claims', 'SAME_AS');
    expect(edges).toHaveLength(1);
  });

  test('retracts old SAME_AS bridge when canonical_file changes', () => {
    const now = new Date().toISOString();
    const oldCanonical = 'file:okta-developer-docs/docs/guides/federated-claims/old/index.md';
    const newCanonical = 'file:okta-developer-docs/docs/guides/federated-claims/main/index.md';

    // Seed stub pointing to old canonical
    db.upsertNode({
      id: 'el:federated-claims',
      type: 'auth_pattern',
      name: 'Federated Claims Expression Context',
      source: 'seed',
      indexed_at: now,
      metadata: { canonical_file: oldCanonical },
    });
    db.upsertNode({ id: oldCanonical, type: 'help_doc', name: 'Old guide', source: 'help-doc', indexed_at: now });
    db.upsertNode({ id: newCanonical, type: 'help_doc', name: 'Main guide', source: 'help-doc', indexed_at: now });

    reconcileStubNodes(db);
    expect(db.getEdgesFrom('el:federated-claims', 'SAME_AS').some(e => e.to_id === oldCanonical)).toBe(true);

    // Update canonical_file to new path
    db.upsertNode({
      id: 'el:federated-claims',
      type: 'auth_pattern',
      name: 'Federated Claims Expression Context',
      source: 'seed',
      indexed_at: now,
      metadata: { canonical_file: newCanonical },
    });

    reconcileStubNodes(db);

    const bridgesAfter = db.getEdgesFrom('el:federated-claims', 'SAME_AS');
    expect(bridgesAfter.some(e => e.to_id === oldCanonical)).toBe(false);
    expect(bridgesAfter.some(e => e.to_id === newCanonical)).toBe(true);
    expect(bridgesAfter).toHaveLength(1);
  });
});
