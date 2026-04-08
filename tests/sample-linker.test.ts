/**
 * Tests for sample-linker.ts — linking orphan sample_file nodes to SDK repos.
 *
 * Uses a temp DB with seeded nodes to verify:
 * - Sample files are linked to parent SDK repos via DEMONSTRATED_BY edges
 * - One edge per sample repo (not per file) to avoid explosion
 * - Confidence is 0.8 for repo mapping
 * - Edges are idempotent
 * - SDK README is used as target node
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { rmSync, mkdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { DB } from '../src/db';
import { linkSamples } from '../src/parsers/sample-linker';

const TEST_DIR = join(tmpdir(), `oktanaut-sample-linker-test-${process.pid}`);
const TEST_DB_PATH = join(TEST_DIR, 'test.db');

let db: DB;

describe('sample-linker', () => {
  beforeEach(() => {
    mkdirSync(TEST_DIR, { recursive: true });
    db = new DB(TEST_DB_PATH);
    db.migrate();
  });

  afterEach(() => {
    db.close();
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
  });

  test('links sample importing @okta/okta-auth-js to sdk node', () => {
    // Create SDK README node
    db.upsertNode({
      id: 'file:okta-auth-js/README.md',
      type: 'sdk_method',
      name: 'okta-auth-js README',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    // Create sample file from samples-js-react
    db.upsertNode({
      id: 'file:samples-js-react/src/App.jsx',
      type: 'sample_file',
      name: 'React login example',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    const result = linkSamples(db);

    expect(result.edgesAdded).toBeGreaterThan(0);
    expect(result.reposLinked).toBeGreaterThan(0);

    // Verify edge was created
    const edges = db.getEdgesFrom('file:okta-auth-js/README.md', 'DEMONSTRATED_BY');
    expect(edges.length).toBeGreaterThan(0);
    expect(edges[0]!.to_id).toBe('file:samples-js-react/src/App.jsx');
    expect(edges[0]!.confidence).toBe(0.8);
    expect(edges[0]!.source).toBe('sample-linker');
  });

  test('links sample in okta-sdk-golang samples/ dir to sdk node', () => {
    db.upsertNode({
      id: 'file:okta-sdk-golang/README.md',
      type: 'sdk_method',
      name: 'okta-sdk-golang README',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:samples-golang/examples/list_apps.go',
      type: 'sample_file',
      name: 'Go app listing example',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    const result = linkSamples(db);

    expect(result.edgesAdded).toBeGreaterThan(0);

    const edges = db.getEdgesFrom('file:okta-sdk-golang/README.md', 'DEMONSTRATED_BY');
    expect(edges.length).toBeGreaterThan(0);
    expect(edges[0]!.to_id).toBe('file:samples-golang/examples/list_apps.go');
  });

  test('creates one edge per sample repo, not per sample file', () => {
    db.upsertNode({
      id: 'file:okta-spring-boot-starter/README.md',
      type: 'sdk_method',
      name: 'okta-spring-boot-starter README',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    // Create multiple sample files from same samples-java-spring repo
    db.upsertNode({
      id: 'file:samples-java-spring/src/main/java/App1.java',
      type: 'sample_file',
      name: 'Spring Boot example 1',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:samples-java-spring/src/main/java/App2.java',
      type: 'sample_file',
      name: 'Spring Boot example 2',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:samples-java-spring/src/main/java/App3.java',
      type: 'sample_file',
      name: 'Spring Boot example 3',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    const result = linkSamples(db);

    // Should create only ONE edge per sample repo, not 3
    expect(result.edgesAdded).toBe(1);

    const edges = db.getEdgesFrom('file:okta-spring-boot-starter/README.md', 'DEMONSTRATED_BY');
    expect(edges.length).toBe(1);

    // Metadata should include sample count
    expect(edges[0]!.metadata?.sample_count).toBe('3');
  });

  test('retracts stale DEMONSTRATED_BY edges when the representative sample changes', () => {
    db.upsertNode({
      id: 'file:okta-spring-boot-starter/README.md',
      type: 'sdk_method',
      name: 'okta-spring-boot-starter README',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:samples-java-spring/src/main/java/ZExample.java',
      type: 'sample_file',
      name: 'Spring Boot example Z',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    linkSamples(db);
    let edges = db.getEdgesFrom('file:okta-spring-boot-starter/README.md', 'DEMONSTRATED_BY');
    expect(edges.length).toBe(1);
    expect(edges[0]!.to_id).toBe('file:samples-java-spring/src/main/java/ZExample.java');

    db.upsertNode({
      id: 'file:samples-java-spring/src/main/java/AExample.java',
      type: 'sample_file',
      name: 'Spring Boot example A',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    linkSamples(db);
    edges = db.getEdgesFrom('file:okta-spring-boot-starter/README.md', 'DEMONSTRATED_BY');
    expect(edges.length).toBe(1);
    expect(edges[0]!.to_id).toBe('file:samples-java-spring/src/main/java/AExample.java');
  });

  test('does not create edge if SDK README does not exist', () => {
    // Create sample without SDK README
    db.upsertNode({
      id: 'file:samples-nodejs-express/src/index.js',
      type: 'sample_file',
      name: 'Express.js example',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    const result = linkSamples(db);

    // Should not create edge since SDK README doesn't exist
    expect(result.edgesAdded).toBe(0);
  });

  test('is idempotent — running twice produces same edge count', () => {
    db.upsertNode({
      id: 'file:okta-angular/README.md',
      type: 'sdk_method',
      name: 'okta-angular README',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:samples-js-angular/src/main.ts',
      type: 'sample_file',
      name: 'Angular example',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    const result1 = linkSamples(db);
    const result2 = linkSamples(db);

    expect(result1.edgesAdded).toBe(result2.edgesAdded);
    expect(result1.reposLinked).toBe(result2.reposLinked);

    const edges = db.getEdgesFrom('file:okta-angular/README.md', 'DEMONSTRATED_BY');
    expect(edges.length).toBe(result1.edgesAdded);
  });

  test('handles sample repos not in SAMPLE_TO_SDK_REPO mapping', () => {
    // Create sample from unmapped repo
    db.upsertNode({
      id: 'file:unknown-samples/src/example.js',
      type: 'sample_file',
      name: 'Unknown example',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    const result = linkSamples(db);

    // Should not crash, just skip unmapped repos
    expect(result.edgesAdded).toBe(0);
    expect(result.reposLinked).toBe(0);
  });

  test('extracts repo name correctly from file: IDs', () => {
    db.upsertNode({
      id: 'file:okta-sdk-python/README.md',
      type: 'sdk_method',
      name: 'okta-sdk-python README',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    // Deeply nested sample file
    db.upsertNode({
      id: 'file:samples-python-flask/src/app/routes/auth.py',
      type: 'sample_file',
      name: 'Flask auth routes',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    const result = linkSamples(db);

    expect(result.edgesAdded).toBeGreaterThan(0);
    expect(result.reposLinked).toBe(1);
  });

  test('maps multiple SDK repos for a single sample repo', () => {
    // samples-js-react maps to both okta-react and okta-auth-js
    db.upsertNode({
      id: 'file:okta-react/README.md',
      type: 'sdk_method',
      name: 'okta-react README',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:okta-auth-js/README.md',
      type: 'sdk_method',
      name: 'okta-auth-js README',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:samples-js-react/src/App.jsx',
      type: 'sample_file',
      name: 'React app',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    const result = linkSamples(db);

    // Should create one edge per SDK repo, so 2 edges total
    expect(result.edgesAdded).toBe(2);
    expect(result.reposLinked).toBe(1); // But only 1 unique sample repo

    const edgesFromReact = db.getEdgesFrom('file:okta-react/README.md', 'DEMONSTRATED_BY');
    const edgesFromAuth = db.getEdgesFrom('file:okta-auth-js/README.md', 'DEMONSTRATED_BY');
    expect(edgesFromReact.length).toBe(1);
    expect(edgesFromAuth.length).toBe(1);
  });

  test('reports repos linked correctly in result', () => {
    db.upsertNode({
      id: 'file:okta-sdk-nodejs/README.md',
      type: 'sdk_method',
      name: 'okta-sdk-nodejs README',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:okta-oidc-android/README.md',
      type: 'sdk_method',
      name: 'okta-oidc-android README',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    // Create samples from two different sample repos
    db.upsertNode({
      id: 'file:samples-nodejs-express/src/index.js',
      type: 'sample_file',
      name: 'Node.js example',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:samples-android/src/MainActivity.kt',
      type: 'sample_file',
      name: 'Android example',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    const result = linkSamples(db);

    expect(result.edgesAdded).toBe(2);
    expect(result.reposLinked).toBe(2); // Two unique sample repos
  });

  test('links only direct docs/*.md files and retracts stale sample-linker doc edges', () => {
    db.upsertNode({
      id: 'file:okta-auth-js/README.md',
      type: 'sdk_method',
      name: 'okta-auth-js README',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:okta-auth-js/docs/idx.md',
      type: 'sdk_method',
      name: 'okta-auth-js docs index',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:okta-auth-js/docs/migration.md',
      type: 'sdk_method',
      name: 'okta-auth-js migration',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    db.upsertNode({
      id: 'file:okta-auth-js/docs/generated/classes/AuthClient.md',
      type: 'sdk_method',
      name: 'generated doc',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    db.upsertEdge({
      from_id: 'file:okta-auth-js/README.md',
      to_id: 'file:okta-auth-js/docs/generated/classes/AuthClient.md',
      relationship: 'EXPLAINED_BY',
      confidence: 0.7,
      source: 'sample-linker',
      metadata: { sdk_repo: 'okta-auth-js' },
      detected_at: new Date().toISOString(),
    });

    const result = linkSamples(db);

    expect(result.sdkDocEdgesAdded).toBe(2);

    const edges = db.getEdgesFrom('file:okta-auth-js/README.md', 'EXPLAINED_BY');
    expect(edges.length).toBe(2);
    expect(edges.map((edge) => edge.to_id).sort()).toEqual([
      'file:okta-auth-js/docs/idx.md',
      'file:okta-auth-js/docs/migration.md',
    ]);
  });

  test('links samples-golang even when 10000+ noise nodes alphabetically precede it', () => {
    db.upsertNode({
      id: 'file:okta-sdk-golang/README.md',
      type: 'sdk_method',
      name: 'okta-sdk-golang README',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    // Insert 10000 noise sample_file nodes with IDs that sort before samples-golang
    for (let i = 0; i < 10000; i++) {
      db.upsertNode({
        id: `file:aaa-noise-${String(i).padStart(5, '0')}/file.go`,
        type: 'sample_file',
        name: `noise ${i}`,
        source: 'sample',
        indexed_at: new Date().toISOString(),
      });
    }

    // Real samples-golang node — sorts after the noise alphabetically
    db.upsertNode({
      id: 'file:samples-golang/examples/list_apps.go',
      type: 'sample_file',
      name: 'Golang list apps example',
      source: 'sample',
      indexed_at: new Date().toISOString(),
    });

    const result = linkSamples(db);

    expect(result.reposLinked).toBeGreaterThan(0);
    const edges = db.getEdgesFrom('file:okta-sdk-golang/README.md', 'DEMONSTRATED_BY');
    expect(edges.length).toBeGreaterThan(0);
  });
});
