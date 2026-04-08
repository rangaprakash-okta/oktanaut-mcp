/**
 * Tests for extractors/readme-relationships.ts — mocked Anthropic SDK.
 *
 * Tests toNodeId, extractChangelogTop20, and runReadmeExtractor
 * with mocked LLM responses.
 */
import { expect, test, describe, beforeEach, afterEach, mock } from 'bun:test';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { DB } from '../src/db';
import { DEFAULT_MODELS } from '../src/config';
import type { OktanautConfig } from '../src/config';

const TEST_DIR = join(tmpdir(), `oktanaut-readme-test-${process.pid}`);

// ---------------------------------------------------------------------------
// Mock Anthropic SDK
// ---------------------------------------------------------------------------
let mockEdges: any[] = [];

mock.module('@anthropic-ai/sdk', () => ({
  default: class MockAnthropic {
    messages = {
      create: mock(async () => ({
        content: [{
          type: 'tool_use',
          id: 'test',
          name: 'extract_edges',
          input: { edges: mockEdges },
        }],
        usage: { input_tokens: 500, output_tokens: 200 },
      })),
    };
  },
}));

const { toNodeId, extractChangelogTop20, runReadmeExtractor } = await import('../src/extractors/readme-relationships');

// ---------------------------------------------------------------------------
// toNodeId tests
// ---------------------------------------------------------------------------
describe('readme-extractor toNodeId', () => {
  test('maps OIE to platform:oie', () => {
    expect(toNodeId('OIE')).toBe('platform:oie');
    expect(toNodeId('Identity Engine')).toBe('platform:oie');
    expect(toNodeId('Okta Identity Engine')).toBe('platform:oie');
  });

  test('maps Classic to platform:classic', () => {
    expect(toNodeId('Classic')).toBe('platform:classic');
    expect(toNodeId('Classic Engine')).toBe('platform:classic');
  });

  test('maps custom authenticator', () => {
    expect(toNodeId('Custom Authenticator')).toBe('auth:custom-authenticator');
    expect(toNodeId('devices SDK')).toBe('auth:custom-authenticator');
  });

  test('maps SDK names to sdk: prefix', () => {
    expect(toNodeId('okta-auth-js')).toBe('sdk:okta-auth-js');
    expect(toNodeId('okta-sdk-golang')).toBe('sdk:okta-sdk-golang');
    expect(toNodeId('terraform-provider-okta')).toBe('sdk:terraform-provider-okta');
  });

  test('maps unknown names with sdk: prefix and kebab-case', () => {
    expect(toNodeId('some library')).toBe('sdk:some-library');
  });
});

// ---------------------------------------------------------------------------
// extractChangelogTop20
// ---------------------------------------------------------------------------
describe('readme-extractor extractChangelogTop20', () => {
  beforeEach(() => {
    mkdirSync(TEST_DIR, { recursive: true });
  });

  afterEach(() => {
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
  });

  test('extracts top lines from CHANGELOG.md', async () => {
    const changelog = Array(500).fill(0).map((_, i) => `Line ${i}`).join('\n');
    writeFileSync(join(TEST_DIR, 'CHANGELOG.md'), changelog);

    const result = await extractChangelogTop20(TEST_DIR);
    expect(result).toContain('Line 0');
    // Should be capped at ~400 lines
    expect(result.split('\n').length).toBeLessThanOrEqual(401);
  });

  test('returns empty string when no CHANGELOG exists', async () => {
    const result = await extractChangelogTop20(TEST_DIR);
    expect(result).toBe('');
  });

  test('handles short changelogs', async () => {
    writeFileSync(join(TEST_DIR, 'CHANGELOG.md'), '# v1.0.0\n\n- Initial release');

    const result = await extractChangelogTop20(TEST_DIR);
    expect(result).toContain('Initial release');
  });
});

// ---------------------------------------------------------------------------
// runReadmeExtractor
// ---------------------------------------------------------------------------
describe('readme-extractor runReadmeExtractor', () => {
  let db: DB;
  const repoDir = join(TEST_DIR, 'test-repo');
  const config = {
    samplesDir: TEST_DIR,
    dbPath: ':memory:',
    logPath: '/tmp/fake.log',
    openApiSpecs: [],
    allowedFetchDomains: [],
    models: { ...DEFAULT_MODELS },
    dataManager: {
      refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 0 },
      autoRepairOnStartup: false,
      backgroundRefreshEnabled: false,
      healthLogRetention: 10,
    },
    clientProfile: 'claude' as const,
    outputMode: 'pretty' as const,
    enforcerMode: 'off' as const,
    llmBaseUrl: 'https://api.anthropic.com',
    analyticsEnabled: false,
  };

  beforeEach(() => {
    mkdirSync(repoDir, { recursive: true });
    db = new DB(':memory:');
    db.migrate();

    mockEdges = [{
      from_component: 'okta-auth-js',
      to_component: 'OIE',
      relationship: 'ONLY_WORKS_IN',
      confidence: 0.9,
      evidence: 'okta-auth-js requires Identity Engine',
    }, {
      from_component: 'okta-oidc-js',
      to_component: 'okta-auth-js',
      relationship: 'REPLACED_BY',
      confidence: 0.85,
      evidence: 'okta-oidc-js is deprecated in favor of okta-auth-js',
    }];
  });

  afterEach(() => {
    db.close();
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
  });

  test('extracts edges from README and inserts into DB', async () => {
    writeFileSync(join(repoDir, 'README.md'), '# okta-auth-js\n\nRequires Identity Engine. Replaces okta-oidc-js.');

    const result = await runReadmeExtractor(db, repoDir, 'okta-auth-js', config as OktanautConfig);

    expect(result.edgesExtracted).toBe(2);
    expect(result.errors.length).toBe(0);

    // Verify edges in DB
    const edges = db.queryAll<{ from_id: string; to_id: string; relationship: string }>(
      'SELECT from_id, to_id, relationship FROM edges WHERE source = ?', ['readme-extracted']
    );
    expect(edges.length).toBe(2);
    expect(edges.some((e: any) => e.relationship === 'ONLY_WORKS_IN')).toBe(true);
    expect(edges.some((e: any) => e.relationship === 'REPLACED_BY')).toBe(true);
  });

  test('creates nodes for edge endpoints', async () => {
    writeFileSync(join(repoDir, 'README.md'), '# test\nSome content about requirements.');

    await runReadmeExtractor(db, repoDir, 'test-repo', config as OktanautConfig);

    // Nodes should have been created
    const nodes = db.queryAll<{ id: string }>('SELECT id FROM nodes WHERE source = ?', ['readme-extracted']);
    expect(nodes.length).toBeGreaterThan(0);
  });

  test('returns zero edges when no files exist', async () => {
    // Empty repo dir — no README, CHANGELOG, or MIGRATION
    const result = await runReadmeExtractor(db, repoDir, 'empty-repo', config as OktanautConfig);
    expect(result.edgesExtracted).toBe(0);
  });

  test('returns cleanly when signal is already aborted', async () => {
    writeFileSync(join(repoDir, 'README.md'), '# test\ncontent');

    const controller = new AbortController();
    controller.abort('server shutdown');

    const result = await runReadmeExtractor(
      db,
      repoDir,
      'cancelled-repo',
      config as OktanautConfig,
      { signal: controller.signal },
    );

    expect(result.edgesExtracted).toBe(0);
    expect(result.errors).toHaveLength(0);
    expect(db.queryAll('SELECT from_id FROM edges WHERE source = ?', ['readme-extracted'])).toHaveLength(0);
  });

  test('filters edges below confidence threshold', async () => {
    mockEdges = [
      { from_component: 'a', to_component: 'b', relationship: 'REQUIRES', confidence: 0.9, evidence: 'high' },
      { from_component: 'c', to_component: 'd', relationship: 'REQUIRES', confidence: 0.5, evidence: 'low' },
    ];
    writeFileSync(join(repoDir, 'README.md'), '# test\ncontent');

    const result = await runReadmeExtractor(db, repoDir, 'filter-repo', config as OktanautConfig);

    // Only the 0.9 confidence edge should be inserted (0.5 filtered by extractEdgesFromSource)
    expect(result.edgesExtracted).toBe(1);
  });

  test('handles all three source files', async () => {
    writeFileSync(join(repoDir, 'README.md'), '# README\nContent');
    writeFileSync(join(repoDir, 'CHANGELOG.md'), '# Changelog\n## v1.0.0');
    writeFileSync(join(repoDir, 'MIGRATION.md'), '# Migration\nUpgrade notes');

    const result = await runReadmeExtractor(db, repoDir, 'multi-source', config as OktanautConfig);
    // 3 source files × 2 edges each (from mockEdges) = up to 6
    expect(result.edgesExtracted).toBeGreaterThan(0);
  });

  test('skips unchanged content (hash check)', async () => {
    writeFileSync(join(repoDir, 'README.md'), '# same content\nnothing changed');

    // First call — extracts edges
    const result1 = await runReadmeExtractor(db, repoDir, 'hash-repo', config as OktanautConfig);
    expect(result1.edgesExtracted).toBeGreaterThan(0);

    // Second call — should skip (hash unchanged), returns 0 new edges
    // But stale edges are deleted and re-inserted, so count may differ
    // The key indicator is that the LLM returns null (skipped)
    const result2 = await runReadmeExtractor(db, repoDir, 'hash-repo', config as OktanautConfig);
    // If skipped, edgesExtracted would be 0 since allEdges is empty
    expect(result2.edgesExtracted).toBe(0);
  });

  test('handles extraction error gracefully', async () => {
    // Write a file but corrupt the mock
    writeFileSync(join(repoDir, 'README.md'), '# test');
    mockEdges = []; // empty edges — should return 0

    const result = await runReadmeExtractor(db, repoDir, 'error-repo', config as OktanautConfig);
    expect(result.errors.length).toBe(0);
    expect(result.edgesExtracted).toBe(0);
  });
});
