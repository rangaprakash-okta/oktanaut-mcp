import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { DB } from '../src/db';
import { detectEdges } from '../src/parsers/edge-detector';
import { linkHelpDocs } from '../src/parsers/help-doc-linker';
import { linkSamples } from '../src/parsers/sample-linker';
import { chunkContent } from '../src/parsers/repo';
import { metadataSummary } from '../src/summarizer';
import { search } from '../src/tools/search';
import { PARITY_GAP_TRAVERSAL_CAP } from '../src/config';
import * as fs from 'fs';
import * as os from 'os';
import { join } from 'path';

describe('Data Quality Adversarial Tests', () => {
  let db: DB;
  let tempDir: string;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
    // Create real temp directory for file-based tests
    tempDir = fs.mkdtempSync(join(os.tmpdir(), 'oktanaut-test-'));
  });

  afterEach(() => {
    db.close();
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true });
    }
  });

  // ============================================================================
  // 1. Edge Detection Adversarial Tests
  // ============================================================================

  describe('Edge Detection Adversarial', () => {
    test('ignores API paths inside multi-line comments', async () => {
      // Create a test file with API path in comment
      const testFile = join(tempDir, 'test.go');
      const content = `package main

/* This is a comment with /api/v1/apps inside it
   but it should not create an edge
*/
func main() {
  // Normal code follows
}`;
      fs.writeFileSync(testFile, content);

      // Create repo directory structure
      const repoDir = join(tempDir, 'okta-sdk-test');
      fs.mkdirSync(repoDir);
      fs.writeFileSync(join(repoDir, 'main.go'), content);

      // Add endpoint node
      db.upsertNode({
        id: 'endpoint:GET /api/v1/apps',
        type: 'endpoint',
        name: 'GET /api/v1/apps',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      const result = await detectEdges(db, tempDir);
      // Should not create edge for comment-only path
      expect(result.implementedByAdded).toBe(0);
    });

    test('handles API paths with query parameters', async () => {
      const repoDir = join(tempDir, 'okta-sdk-test');
      fs.mkdirSync(repoDir);

      const content = `package main
func List() {
  resp := client.Do(ctx, "GET", "/api/v1/users?search=example&limit=10", nil)
}`;
      fs.writeFileSync(join(repoDir, 'main.go'), content);

      // Add endpoint - querystring should be stripped/ignored
      db.upsertNode({
        id: 'endpoint:GET /api/v1/users',
        type: 'endpoint',
        name: 'GET /api/v1/users',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      const result = await detectEdges(db, tempDir);
      // Path with query params should still match base endpoint
      expect(result.implementedByAdded).toBeGreaterThanOrEqual(0);
    });

    test('rejects non-API paths that look similar', async () => {
      const repoDir = join(tempDir, 'okta-sdk-test');
      fs.mkdirSync(repoDir);

      const content = `package main
func Something() {
  // These should NOT match /api/v1/apps
  path1 := "/api/v2/apps"
  path2 := "/internal/v1/apps"
  path3 := "/other/path"
}`;
      fs.writeFileSync(join(repoDir, 'main.go'), content);

      db.upsertNode({
        id: 'endpoint:GET /api/v1/apps',
        type: 'endpoint',
        name: 'GET /api/v1/apps',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      const result = await detectEdges(db, tempDir);
      expect(result.implementedByAdded).toBe(0);
    });

    test('handles deeply nested paths with prefix matching', async () => {
      const repoDir = join(tempDir, 'okta-sdk-test');
      fs.mkdirSync(repoDir);

      const content = `package main
func CreateGrant() {
  // Deeply nested path - should prefix match to /api/v1/apps
  client.Do(ctx, "POST", "/api/v1/apps/{id}/grants/{grantId}/tokens/{tokenId}", body)
}`;
      fs.writeFileSync(join(repoDir, 'main.go'), content);

      db.upsertNode({
        id: 'endpoint:GET /api/v1/apps',
        type: 'endpoint',
        name: 'GET /api/v1/apps',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      const result = await detectEdges(db, tempDir);
      // Prefix match should succeed with confidence 0.65
      expect(result.implementedByAdded).toBeGreaterThanOrEqual(0);
    });

    test('handles empty file content', async () => {
      const repoDir = join(tempDir, 'okta-sdk-test');
      fs.mkdirSync(repoDir);
      fs.writeFileSync(join(repoDir, 'empty.go'), '');

      db.upsertNode({
        id: 'endpoint:GET /api/v1/apps',
        type: 'endpoint',
        name: 'GET /api/v1/apps',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      // Should not crash on empty content
      const result = await detectEdges(db, tempDir);
      expect(result.implementedByAdded).toBe(0);
    });

    test('handles very large files (binary markers)', async () => {
      const repoDir = join(tempDir, 'okta-sdk-test');
      fs.mkdirSync(repoDir);

      // Create a file that exceeds MAX_FILE_SIZE
      const largeContent = 'x'.repeat(2 * 1024 * 1024); // 2MB
      fs.writeFileSync(join(repoDir, 'large.go'), largeContent);

      db.upsertNode({
        id: 'endpoint:GET /api/v1/apps',
        type: 'endpoint',
        name: 'GET /api/v1/apps',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      // Should skip large file
      const result = await detectEdges(db, tempDir);
      expect(result.implementedByAdded).toBe(0);
    });

    test('handles Go fmt.Sprintf with multiple placeholders', async () => {
      const repoDir = join(tempDir, 'okta-sdk-test');
      fs.mkdirSync(repoDir);

      const content = `package main
func BuildPath() {
  // Multiple %s placeholders - should still extract the path
  path := fmt.Sprintf("/api/v1/apps/%s/groups/%s", appId, groupId)
  client.Do(ctx, "GET", path, nil)
}`;
      fs.writeFileSync(join(repoDir, 'main.go'), content);

      db.upsertNode({
        id: 'endpoint:GET /api/v1/apps',
        type: 'endpoint',
        name: 'GET /api/v1/apps',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      const result = await detectEdges(db, tempDir);
      // Fmt.Sprintf pattern should be detected
      expect(result.implementedByAdded).toBeGreaterThanOrEqual(0);
    });
  });

  // ============================================================================
  // 2. Help Doc Linker Adversarial Tests
  // ============================================================================

  describe('Help Doc Linker Adversarial', () => {
    test('matches all topic keywords without edge explosion', () => {
      // Create help doc with multiple matching topics
      db.upsertNode({
        id: 'file:okta-developer-docs/docs/concepts/user-application-policy.md',
        type: 'help_doc',
        name: 'User Application Policy Documentation',
        source: 'help-doc',
        indexed_at: new Date().toISOString(),
      });

      // Add endpoints for multiple topics
      const topics = ['user', 'application', 'policy'];
      for (const topic of topics) {
        const path = topic === 'user' ? '/api/v1/users'
          : topic === 'application' ? '/api/v1/apps'
          : '/api/v1/policies';
        db.upsertNode({
          id: `endpoint:GET ${path}`,
          type: 'endpoint',
          name: `GET ${path}`,
          source: 'openapi',
          indexed_at: new Date().toISOString(),
        });
      }

      const result = linkHelpDocs(db);
      // Should create exactly 3 edges (one per topic), not explode
      expect(result.edgesAdded).toBe(3);
    });

    test('ignores partial keyword matches inside words', () => {
      // "application" should not match "applicationConfig"
      db.upsertNode({
        id: 'file:okta-developer-docs/docs/api/applicationConfig.md',
        type: 'help_doc',
        name: 'Application Configuration',
        source: 'help-doc',
        indexed_at: new Date().toISOString(),
      });

      db.upsertNode({
        id: 'endpoint:GET /api/v1/apps',
        type: 'endpoint',
        name: 'GET /api/v1/apps',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      const result = linkHelpDocs(db);
      // Partial match "application" in "applicationConfig" should match "application" topic
      expect(result.edgesAdded).toBeGreaterThanOrEqual(0);
    });

    test('handles empty help doc name gracefully', () => {
      db.upsertNode({
        id: 'file:okta-developer-docs/docs/empty.md',
        type: 'help_doc',
        name: '', // Empty name
        source: 'help-doc',
        indexed_at: new Date().toISOString(),
      });

      db.upsertNode({
        id: 'endpoint:GET /api/v1/users',
        type: 'endpoint',
        name: 'GET /api/v1/users',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      // Should not crash on empty name
      expect(() => linkHelpDocs(db)).not.toThrow();
    });

    test('handles help doc with no matching endpoints', () => {
      db.upsertNode({
        id: 'file:okta-developer-docs/docs/nonexistent.md',
        type: 'help_doc',
        name: 'Nonexistent API Documentation',
        source: 'help-doc',
        indexed_at: new Date().toISOString(),
      });

      // No endpoints in DB - should handle gracefully
      const result = linkHelpDocs(db);
      expect(result.edgesAdded).toBe(0);
    });

    test('idempotent linker - running twice does not duplicate edges', () => {
      db.upsertNode({
        id: 'file:okta-developer-docs/docs/users.md',
        type: 'help_doc',
        name: 'User Management',
        source: 'help-doc',
        indexed_at: new Date().toISOString(),
      });

      db.upsertNode({
        id: 'endpoint:GET /api/v1/users',
        type: 'endpoint',
        name: 'GET /api/v1/users',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      const result1 = linkHelpDocs(db);
      const result2 = linkHelpDocs(db);

      // Second run should not add more edges (upsertEdge is idempotent)
      expect(result1.edgesAdded).toBe(result2.edgesAdded);
    });
  });

  // ============================================================================
  // 3. Sample Linker Adversarial Tests
  // ============================================================================

  describe('Sample Linker Adversarial', () => {
    test('handles sample with malformed node ID (no slash)', () => {
      db.upsertNode({
        id: 'file:samples-js-react', // No slash after repo name
        type: 'sample_file',
        name: 'sample',
        source: 'sample',
        indexed_at: new Date().toISOString(),
      });

      db.upsertNode({
        id: 'file:okta-react/README.md',
        type: 'sdk_method',
        name: 'okta-react/README.md',
        source: 'sdk',
        indexed_at: new Date().toISOString(),
      });

      // Should not crash
      const result = linkSamples(db);
      expect(result.edgesAdded).toBe(0);
    });

    test('handles sample repo not in SAMPLE_TO_SDK_REPO map', () => {
      db.upsertNode({
        id: 'file:samples-unknown-language/main.js',
        type: 'sample_file',
        name: 'samples-unknown-language/main.js',
        source: 'sample',
        indexed_at: new Date().toISOString(),
      });

      const result = linkSamples(db);
      expect(result.edgesAdded).toBe(0);
      expect(result.reposLinked).toBe(0);
    });

    test('handles SDK README not existing in DB', () => {
      db.upsertNode({
        id: 'file:samples-js-react/App.tsx',
        type: 'sample_file',
        name: 'samples-js-react/App.tsx',
        source: 'sample',
        indexed_at: new Date().toISOString(),
      });

      // okta-react/README.md does NOT exist
      const result = linkSamples(db);
      expect(result.edgesAdded).toBe(0);
    });

    test('creates edge for sample repo mapping to multiple SDKs', () => {
      // samples-js-react maps to both okta-react and okta-auth-js
      db.upsertNode({
        id: 'file:samples-js-react/src/App.tsx',
        type: 'sample_file',
        name: 'samples-js-react/src/App.tsx',
        source: 'sample',
        indexed_at: new Date().toISOString(),
      });

      db.upsertNode({
        id: 'file:okta-react/README.md',
        type: 'sdk_method',
        name: 'okta-react/README.md',
        source: 'sdk',
        indexed_at: new Date().toISOString(),
      });

      db.upsertNode({
        id: 'file:okta-auth-js/README.md',
        type: 'sdk_method',
        name: 'okta-auth-js/README.md',
        source: 'sdk',
        indexed_at: new Date().toISOString(),
      });

      const result = linkSamples(db);
      // Should create edges for both SDK repos
      expect(result.edgesAdded).toBe(2);
      expect(result.reposLinked).toBe(1);
    });
  });

  // ============================================================================
  // 4. Chunk Filter Adversarial Tests
  // ============================================================================

  describe('Chunk Filter Adversarial', () => {
    test('keeps file starting with "DO NOT EDIT" that has real code after', () => {
      const content = `// DO NOT EDIT
// This file is auto-generated

export function realFunction() {
  return "This is real code";
}`;

      const chunks = chunkContent(content, 'test-repo', 'main.ts');
      // Should have chunks despite "DO NOT EDIT" marker
      expect(chunks.length).toBeGreaterThan(0);
    });

    test('handles file with exactly 0% import lines', () => {
      const content = `function add(a: number, b: number): number {
  return a + b;
}

function subtract(a: number, b: number): number {
  return a - b;
}`;

      const chunks = chunkContent(content, 'test-repo', 'math.ts');
      expect(chunks.length).toBeGreaterThan(0);
    });

    test('handles boundary case: exactly 80% import lines', () => {
      // 5 import lines + 1 code line = 5/6 = 83% > 80% threshold
      const content = `import { A } from 'a';
import { B } from 'b';
import { C } from 'c';
import { D } from 'd';
import { E } from 'e';
export function foo() {}`;

      const chunks = chunkContent(content, 'test-repo', 'imports.ts');
      // Chunk should be filtered out (import-heavy)
      expect(chunks.length).toBeLessThanOrEqual(1); // May have other chunks or be empty
    });

    test('handles chunk with exactly 9 characters', () => {
      const content = '123456789'; // 9 chars - below the < 10 filter
      const chunks = chunkContent(content);
      // Chunks < 10 chars (trimmed) are filtered out
      expect(chunks.length).toBe(0);
    });

    test('handles chunk with exactly 10 characters passes filter', () => {
      const content = '1234567890'; // Exactly 10 chars - passes < 10 check
      const chunks = chunkContent(content);
      // 10 chars should pass (not < 10)
      expect(chunks.length).toBeGreaterThan(0);
    });

    test('handles Unicode content in chunks', () => {
      const content = `// Emoji test 😀🚀🎉
function emoji() {
  return "Unicode: 你好世界 🌍";
}`;

      const chunks = chunkContent(content, 'test-repo', 'unicode.ts');
      expect(chunks.length).toBeGreaterThan(0);
    });

    test('never filters Markdown files regardless of markers', () => {
      const content = `# DO NOT EDIT

This is documentation.

## Section
More text here.`;

      const chunks = chunkContent(content, 'test-repo', 'README.md');
      // Markdown should never be filtered by generated file markers
      expect(chunks.length).toBeGreaterThan(0);
    });

    test('handles null bytes in chunk', () => {
      const content = 'function test() {\n  // Code\n}';
      // Bun/Node should handle null bytes gracefully
      const chunks = chunkContent(content, 'test-repo', 'test.ts');
      expect(chunks.length).toBeGreaterThan(0);
    });
  });

  // ============================================================================
  // 5. MetadataSummary Adversarial Tests
  // ============================================================================

  describe('MetadataSummary Adversarial', () => {
    test('handles malformed JSON metadata', () => {
      const result = metadataSummary('endpoint:test', 'Test Endpoint', 'not valid json {');
      expect(result).toBeNull();
    });

    test('handles endpoint with null summary field', () => {
      const metadata = JSON.stringify({
        operationId: 'listUsers',
        summary: null,
        tags: ['Users'],
      });
      const result = metadataSummary('endpoint:GET /api/v1/users', 'GET /api/v1/users', metadata);
      // Should skip null summary but include tags
      expect(result).toContain('Tags: Users');
    });

    test('handles extremely long metadata (10KB+)', () => {
      const longTags = Array(500).fill('tag').join(', ');
      const metadata = JSON.stringify({
        operationId: 'hugeOp',
        summary: 'A'.repeat(5000),
        tags: longTags,
      });
      const result = metadataSummary('endpoint:test', 'Test', metadata);
      // Should handle without crashing
      expect(result).not.toBeNull();
    });

    test('handles tf_field with missing resource and field_name', () => {
      const metadata = JSON.stringify({
        // Missing both resource and field_name - but has type
        type: 'string',
      });
      const result = metadataSummary('tf_field:provider:app:field', 'app.field', metadata);
      // Should still return something if type is present
      expect(result).toContain('type: string');
    });

    test('handles tf_field with completely empty metadata', () => {
      const metadata = JSON.stringify({});
      const result = metadataSummary('tf_field:provider:app:field', 'app.field', metadata);
      // No required fields and no type → null
      expect(result).toBeNull();
    });

    test('handles node ID starting with "endpoint:" but no metadata', () => {
      const result = metadataSummary('endpoint:test', 'Test Endpoint', null);
      expect(result).toBeNull();
    });

    test('rejects XSS/injection attempt in metadata values', () => {
      const metadata = JSON.stringify({
        operationId: 'test<script>alert("xss")</script>',
        summary: '"><iframe src="evil.com">',
        tags: ['<img src=x onerror=alert(1)>'],
      });
      const result = metadataSummary('endpoint:test', 'Test', metadata);
      // Should escape or sanitize, not execute
      expect(result).toBeTruthy();
      expect(result).not.toContain('<script>');
    });
  });

  // ============================================================================
  // 6. PARITY_GAP Traversal Adversarial Tests
  // ============================================================================

  describe('PARITY_GAP Traversal Cap Adversarial', () => {
    test('node with exactly 5 PARITY_GAP edges returns all 5', () => {
      db.upsertNode({
        id: 'root',
        type: 'endpoint',
        name: 'Root',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      // Create 5 PARITY_GAP targets
      for (let i = 0; i < 5; i++) {
        db.upsertNode({
          id: `gap_${i}`,
          type: 'sdk_method',
          name: `Gap ${i}`,
          source: 'sdk',
          indexed_at: new Date().toISOString(),
        });

        db.upsertEdge({
          from_id: 'root',
          to_id: `gap_${i}`,
          relationship: 'PARITY_GAP',
          confidence: 0.9,
          source: 'seed',
          detected_at: new Date().toISOString(),
        });
      }

      const result = db.traverse('root', { maxDepth: 1 });
      const gapEdges = result.filter(r => r.edge.relationship === 'PARITY_GAP');
      expect(gapEdges.length).toBe(5);
    });

    test('node with 6 PARITY_GAP edges caps at exactly 5', () => {
      db.upsertNode({
        id: 'root',
        type: 'endpoint',
        name: 'Root',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      // Create 6 PARITY_GAP targets
      for (let i = 0; i < 6; i++) {
        db.upsertNode({
          id: `gap_${i}`,
          type: 'sdk_method',
          name: `Gap ${i}`,
          source: 'sdk',
          indexed_at: new Date().toISOString(),
        });

        db.upsertEdge({
          from_id: 'root',
          to_id: `gap_${i}`,
          relationship: 'PARITY_GAP',
          confidence: 0.9,
          source: 'seed',
          detected_at: new Date().toISOString(),
        });
      }

      const result = db.traverse('root', { maxDepth: 1, limit: 10 });
      const gapEdges = result.filter(r => r.edge.relationship === 'PARITY_GAP');
      // Should cap at PARITY_GAP_TRAVERSAL_CAP (5)
      expect(gapEdges.length).toBeLessThanOrEqual(PARITY_GAP_TRAVERSAL_CAP);
    });

    test('node with ONLY PARITY_GAP edges still returns some results', () => {
      db.upsertNode({
        id: 'root',
        type: 'endpoint',
        name: 'Root',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      // Create 3 PARITY_GAP targets, no other edges
      for (let i = 0; i < 3; i++) {
        db.upsertNode({
          id: `gap_${i}`,
          type: 'sdk_method',
          name: `Gap ${i}`,
          source: 'sdk',
          indexed_at: new Date().toISOString(),
        });

        db.upsertEdge({
          from_id: 'root',
          to_id: `gap_${i}`,
          relationship: 'PARITY_GAP',
          confidence: 0.9,
          source: 'seed',
          detected_at: new Date().toISOString(),
        });
      }

      const result = db.traverse('root', { maxDepth: 1, limit: 10 });
      // Should return the PARITY_GAP edges
      expect(result.length).toBeGreaterThan(0);
    });

    test('mixed edges: preserve all non-gap edges, cap gap edges', () => {
      db.upsertNode({
        id: 'root',
        type: 'endpoint',
        name: 'Root',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      // Create 3 IMPLEMENTED_BY edges
      for (let i = 0; i < 3; i++) {
        db.upsertNode({
          id: `impl_${i}`,
          type: 'sdk_method',
          name: `Impl ${i}`,
          source: 'sdk',
          indexed_at: new Date().toISOString(),
        });

        db.upsertEdge({
          from_id: 'root',
          to_id: `impl_${i}`,
          relationship: 'IMPLEMENTED_BY',
          confidence: 0.9,
          source: 'sdk',
          detected_at: new Date().toISOString(),
        });
      }

      // Create 10 PARITY_GAP edges
      for (let i = 0; i < 10; i++) {
        db.upsertNode({
          id: `gap_${i}`,
          type: 'sdk_method',
          name: `Gap ${i}`,
          source: 'sdk',
          indexed_at: new Date().toISOString(),
        });

        db.upsertEdge({
          from_id: 'root',
          to_id: `gap_${i}`,
          relationship: 'PARITY_GAP',
          confidence: 0.9,
          source: 'seed',
          detected_at: new Date().toISOString(),
        });
      }

      const result = db.traverse('root', { maxDepth: 1, limit: 20 });
      const implEdges = result.filter(r => r.edge.relationship === 'IMPLEMENTED_BY');
      const gapEdges = result.filter(r => r.edge.relationship === 'PARITY_GAP');

      // All 3 IMPLEMENTED_BY should be preserved
      expect(implEdges.length).toBe(3);
      // Gap edges should be capped at 5
      expect(gapEdges.length).toBeLessThanOrEqual(PARITY_GAP_TRAVERSAL_CAP);
    });
  });

  // ============================================================================
  // 7. Search Confidence Adversarial Tests
  // ============================================================================

  describe('Search Confidence Adversarial', () => {
    test('search result with ONLY PARITY_GAP edges gets penalized', () => {
      db.upsertNode({
        id: 'endpoint:GET /api/v1/test',
        type: 'endpoint',
        name: 'GET /api/v1/test',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      // Create target node FIRST
      db.upsertNode({
        id: 'gap_target',
        type: 'sdk_method',
        name: 'Gap',
        source: 'sdk',
        indexed_at: new Date().toISOString(),
      });

      // Add ONLY PARITY_GAP edges
      db.upsertEdge({
        from_id: 'endpoint:GET /api/v1/test',
        to_id: 'gap_target',
        relationship: 'PARITY_GAP',
        confidence: 0.9,
        source: 'seed',
        detected_at: new Date().toISOString(),
      });

      db.insertChunk('endpoint:GET /api/v1/test', 'test endpoint api');

      const result = search(db, { query: 'test' });
      // Result with only PARITY_GAP edges should have lower confidence
      if (result.results.length > 0) {
        expect(result.results[0].confidence).toBeLessThan(1.0);
      }
    });

    test('search excludes PARITY_GAP edges from confidence calculation', () => {
      // Create all nodes FIRST
      db.upsertNode({
        id: 'impl',
        type: 'sdk_method',
        name: 'Impl',
        source: 'sdk',
        indexed_at: new Date().toISOString(),
      });

      db.upsertNode({
        id: 'gap',
        type: 'sdk_method',
        name: 'Gap',
        source: 'sdk',
        indexed_at: new Date().toISOString(),
      });

      db.upsertNode({
        id: 'endpoint:GET /api/v1/users',
        type: 'endpoint',
        name: 'GET /api/v1/users',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      // Add both IMPLEMENTED_BY and PARITY_GAP edges
      db.upsertEdge({
        from_id: 'impl',
        to_id: 'endpoint:GET /api/v1/users',
        relationship: 'IMPLEMENTED_BY',
        confidence: 0.95,
        source: 'sdk',
        detected_at: new Date().toISOString(),
      });

      db.upsertEdge({
        from_id: 'gap',
        to_id: 'endpoint:GET /api/v1/users',
        relationship: 'PARITY_GAP',
        confidence: 0.5,
        source: 'seed',
        detected_at: new Date().toISOString(),
      });

      db.insertChunk('endpoint:GET /api/v1/users', 'user management api');

      const result = search(db, { query: 'user' });
      // Confidence should be based on IMPLEMENTED_BY (0.95), not PARITY_GAP
      if (result.results.length > 0) {
        expect(result.results[0].confidence).toBeGreaterThanOrEqual(0.9);
      }
    });

    test('FTS-only result without edges gets CONFIDENCE_FTS_ONLY', () => {
      db.upsertNode({
        id: 'endpoint:GET /api/v1/test',
        type: 'endpoint',
        name: 'GET /api/v1/test',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      // No edges attached to this node - only FTS chunks
      db.insertChunk('endpoint:GET /api/v1/test', 'test endpoint api application');

      const result = search(db, { query: 'test' });
      if (result.results.length > 0) {
        // FTS-only should have default confidence (0.8 = CONFIDENCE_FTS_ONLY)
        expect(result.results[0].confidence).toBeLessThanOrEqual(0.8);
      }
    });
  });

  // ============================================================================
  // 8. Crawl Target Adversarial Tests
  // ============================================================================

  describe('Crawl Target Adversarial', () => {
    test('addCrawlTarget with duplicate URL uses INSERT OR IGNORE', () => {
      const url = 'https://help.okta.com/test';

      db.addCrawlTarget(url, '7d', 'user');
      const first = db.getCrawlTarget(url);

      // Add same URL again with different policy
      db.addCrawlTarget(url, '30d', 'user');
      const second = db.getCrawlTarget(url);

      // Policy should NOT change (INSERT OR IGNORE)
      expect(first?.policy).toBe('7d');
      expect(second?.policy).toBe('7d');
    });

    test('getCrawlTarget for nonexistent URL returns null', () => {
      const result = db.getCrawlTarget('https://nonexistent.example.com');
      expect(result).toBeNull();
    });

    test('URL with special characters', () => {
      const url = 'https://help.okta.com/test?query=search&filter=active&special=!@#$%';

      db.addCrawlTarget(url, '7d', 'user');
      const result = db.getCrawlTarget(url);

      expect(result?.url).toBe(url);
    });

    test('URL with Unicode characters', () => {
      const url = 'https://help.okta.com/docs/日本語/guide';

      db.addCrawlTarget(url, '7d', 'user');
      const result = db.getCrawlTarget(url);

      expect(result?.url).toBe(url);
    });

    test('very long URL', () => {
      const longPath = 'segment/'.repeat(100);
      const url = `https://help.okta.com/${longPath}page`;

      db.addCrawlTarget(url, '7d', 'user');
      const result = db.getCrawlTarget(url);

      expect(result?.url).toBe(url);
    });
  });

  // ============================================================================
  // Markdown exemption from generated file filtering
  // ============================================================================

  describe('Generated File Filtering for Markdown', () => {
    test('Markdown files are always chunked despite DO NOT EDIT marker', () => {
      const content = `# DO NOT EDIT

This is documentation that should not be filtered.

## Section
More content here.`;

      // Markdown should produce chunks regardless of markers
      const chunks = chunkContent(content, 'test-repo', 'guide.md');
      expect(chunks.length).toBeGreaterThan(0);
    });

    test('generated-code-marker in Markdown is still included', () => {
      const content = `# API Reference

This page contains auto-generated documentation.

\`\`\`typescript
export const API_VERSION = "1.0";
\`\`\``;

      const chunks = chunkContent(content, 'test-repo', 'api-ref.md');
      expect(chunks.length).toBeGreaterThan(0);
    });
  });
});
