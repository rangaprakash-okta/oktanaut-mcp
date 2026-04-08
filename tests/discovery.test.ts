/**
 * Tests for the discovery pipeline: manifest DB tables, coverage scores, and discovery module.
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { DB } from '../src/db';
import { discoverSitemapUrls } from '../src/discovery';

describe('Coverage Manifest DB', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });

  afterEach(() => {
    db.close();
  });

  describe('manifest_repos', () => {
    test('upserts and retrieves a repo', () => {
      db.upsertManifestRepo({
        repoName: 'okta-auth-js',
        description: 'Auth JS SDK',
        language: 'TypeScript',
        topics: ['sdk', 'auth', 'oidc'],
        archived: false,
        pushedAt: '2026-03-29T00:00:00Z',
        stars: 479,
        hasOpenapi: false,
        hasDocs: true,
        hasSamples: false,
        hasChangelog: true,
        latestRelease: 'v7.8.0',
        isIndexed: true,
      });

      const repos = db.getManifestRepos();
      expect(repos).toHaveLength(1);
      expect(repos[0].repoName).toBe('okta-auth-js');
      expect(repos[0].description).toBe('Auth JS SDK');
      expect(repos[0].topics).toEqual(['sdk', 'auth', 'oidc']);
      expect(repos[0].stars).toBe(479);
      expect(repos[0].isIndexed).toBe(true);
      expect(repos[0].hasChangelog).toBe(true);
    });

    test('upsert updates existing repo', () => {
      db.upsertManifestRepo({ repoName: 'okta-sdk-golang', stars: 100 });
      db.upsertManifestRepo({ repoName: 'okta-sdk-golang', stars: 205, language: 'Go' });

      const repos = db.getManifestRepos();
      expect(repos).toHaveLength(1);
      expect(repos[0].stars).toBe(205);
      expect(repos[0].language).toBe('Go');
    });

    test('handles multiple repos sorted by name', () => {
      db.upsertManifestRepo({ repoName: 'z-repo' });
      db.upsertManifestRepo({ repoName: 'a-repo' });
      db.upsertManifestRepo({ repoName: 'm-repo' });

      const repos = db.getManifestRepos();
      expect(repos.map(r => r.repoName)).toEqual(['a-repo', 'm-repo', 'z-repo']);
    });
  });

  describe('manifest_specs', () => {
    test('upserts and retrieves a spec', () => {
      db.upsertManifestSpec('okta-management-openapi-spec', 'dist/current/management.yaml', 'openapi3', 500);

      const specs = db.getManifestSpecs();
      expect(specs).toHaveLength(1);
      expect(specs[0].repoName).toBe('okta-management-openapi-spec');
      expect(specs[0].specPath).toBe('dist/current/management.yaml');
      expect(specs[0].endpointCount).toBe(500);
    });

    test('upsert updates existing spec', () => {
      db.upsertManifestSpec('repo', 'spec.yaml', 'openapi3', 100);
      db.upsertManifestSpec('repo', 'spec.yaml', 'openapi3', 200);

      const specs = db.getManifestSpecs();
      expect(specs).toHaveLength(1);
      expect(specs[0].endpointCount).toBe(200);
    });
  });

  describe('manifest_gaps', () => {
    test('inserts and retrieves gaps', () => {
      db.insertManifestGap('unindexed_repo', 'okta-mcp-server', 'New repo not in tier list', 'high');
      db.insertManifestGap('missing_spec', 'identity-governance-api', 'No OpenAPI spec found', 'critical');

      const gaps = db.getManifestGaps();
      expect(gaps).toHaveLength(2);
      // Critical sorts before high
      expect(gaps[0].severity).toBe('critical');
      expect(gaps[1].severity).toBe('high');
    });

    test('excludes resolved gaps', () => {
      db.insertManifestGap('unindexed_repo', 'test-repo', 'desc', 'low');
      // Resolve it
      db.queryAll("UPDATE manifest_gaps SET resolved_at = datetime('now') WHERE entity_name = ?", ['test-repo']);

      const gaps = db.getManifestGaps();
      expect(gaps).toHaveLength(0);
    });
  });

  describe('clearManifest()', () => {
    test('clears all manifest data', () => {
      db.upsertManifestRepo({ repoName: 'test-repo' });
      db.upsertManifestSpec('test-repo', 'spec.yaml');
      db.insertManifestGap('test', 'test', 'test', 'low');

      db.clearManifest();

      expect(db.getManifestRepos()).toHaveLength(0);
      expect(db.getManifestSpecs()).toHaveLength(0);
      expect(db.getManifestGaps()).toHaveLength(0);
    });
  });

  describe('getCoverageScores()', () => {
    const ts = '2026-01-01T00:00:00Z';

    test('computes repo coverage from manifest', () => {
      db.upsertManifestRepo({ repoName: 'indexed-repo', isIndexed: true });
      db.upsertManifestRepo({ repoName: 'missing-repo', isIndexed: false });
      db.upsertManifestRepo({ repoName: 'archived-repo', archived: true, isIndexed: false });

      const scores = db.getCoverageScores();
      // 1 indexed / 2 non-archived = 50%
      expect(scores.repos.indexed).toBe(1);
      expect(scores.repos.total).toBe(2);
      expect(scores.repos.pct).toBe(50);
    });

    test('computes endpoint coverage', () => {
      // Create 3 endpoints, give 2 chunks. Sentinel endpoint-like nodes should not inflate totals.
      db.upsertNode({ id: 'endpoint:GET /users', type: 'endpoint', name: 'GET /users', source: 'openapi', indexed_at: ts });
      db.upsertNode({ id: 'endpoint:POST /users', type: 'endpoint', name: 'POST /users', source: 'openapi', indexed_at: ts });
      db.upsertNode({ id: 'endpoint:DELETE /users', type: 'endpoint', name: 'DELETE /users', source: 'openapi', indexed_at: ts });
      db.upsertNode({ id: 'openapi:management-spec', type: 'endpoint', name: 'Okta Management OpenAPI Spec', source: 'openapi', indexed_at: ts });
      db.insertChunk('endpoint:GET /users', 'Gets users');
      db.insertChunk('endpoint:POST /users', 'Creates user');

      const scores = db.getCoverageScores();
      expect(scores.endpoints.total).toBe(3);
      expect(scores.endpoints.withChunks).toBe(2);
      expect(scores.endpoints.pct).toBe(67);
    });

    test('computes SDK method edge coverage', () => {
      db.upsertNode({ id: 'endpoint:GET /users', type: 'endpoint', name: 'GET /users', source: 'openapi', indexed_at: ts });
      db.upsertNode({ id: 'sdk:go:GetUser', type: 'sdk_method', name: 'GetUser', source: 'sdk', indexed_at: ts });
      db.upsertNode({ id: 'sdk:go:ListUsers', type: 'sdk_method', name: 'ListUsers', source: 'sdk', indexed_at: ts });
      db.upsertNode({ id: 'sdk:go:CreateUser', type: 'sdk_method', name: 'CreateUser', source: 'sdk', indexed_at: ts });
      db.upsertNode({ id: 'file:okta-sdk-golang/users.go', type: 'sdk_method', name: 'users.go', source: 'sdk', indexed_at: ts });
      db.upsertNode({ id: 'sdk_method:terraform-provider-okta:Apply', type: 'sdk_method', name: 'Apply', source: 'sdk', indexed_at: ts });
      // Only 1 has IMPLEMENTED_BY
      db.upsertEdge({ from_id: 'sdk:go:GetUser', to_id: 'endpoint:GET /users', relationship: 'IMPLEMENTED_BY', confidence: 0.95, source: 'sdk', detected_at: ts });
      db.upsertEdge({ from_id: 'file:okta-sdk-golang/users.go', to_id: 'endpoint:GET /users', relationship: 'IMPLEMENTED_BY', confidence: 0.95, source: 'sdk', detected_at: ts });

      const scores = db.getCoverageScores();
      expect(scores.sdkMethods.total).toBe(3);
      expect(scores.sdkMethods.withEdges).toBe(1);
      expect(scores.sdkMethods.pct).toBe(33);
    });

    test('computes doc coverage for API endpoints only', () => {
      db.upsertNode({ id: 'endpoint:GET /users', type: 'endpoint', name: 'GET /users', source: 'openapi', indexed_at: ts });
      db.upsertNode({ id: 'endpoint:POST /users', type: 'endpoint', name: 'POST /users', source: 'openapi', indexed_at: ts });
      db.upsertNode({ id: 'tf_resource:terraform-provider-okta:app_oauth', type: 'tf_resource', name: 'app_oauth', source: 'terraform', indexed_at: ts });
      db.upsertNode({ id: 'doc:users', type: 'help_doc', name: 'Users guide', source: 'help-doc', indexed_at: ts });
      db.upsertNode({ id: 'doc:app-oauth', type: 'help_doc', name: 'App guide', source: 'help-doc', indexed_at: ts });
      db.upsertEdge({ from_id: 'endpoint:GET /users', to_id: 'doc:users', relationship: 'DOCUMENTED_BY', confidence: 0.9, source: 'help-doc', detected_at: ts });
      db.upsertEdge({ from_id: 'tf_resource:terraform-provider-okta:app_oauth', to_id: 'doc:app-oauth', relationship: 'DOCUMENTED_BY', confidence: 0.9, source: 'terraform', detected_at: ts });

      const scores = db.getCoverageScores();
      expect(scores.docs.total).toBe(2);
      expect(scores.docs.linked).toBe(1);
      expect(scores.docs.pct).toBe(50);
    });

    test('includes unresolved gaps', () => {
      db.insertManifestGap('unindexed_repo', 'new-repo', 'Not indexed', 'high');
      db.insertManifestGap('missing_spec', 'governance-api', 'No spec', 'critical');

      const scores = db.getCoverageScores();
      expect(scores.gaps).toHaveLength(2);
    });
  });

  describe('getCoverageSummary()', () => {
    const ts = '2026-01-01T00:00:00Z';

    test('summarizes canonical SDK coverage and live gap state', () => {
      db.upsertNode({
        id: 'endpoint:GET /users',
        type: 'endpoint',
        name: 'GET /users',
        source: 'openapi',
        indexed_at: ts,
        metadata: { specFamilies: ['management'] },
      });
      db.upsertNode({
        id: 'endpoint:POST /users',
        type: 'endpoint',
        name: 'POST /users',
        source: 'openapi',
        indexed_at: ts,
        metadata: { specFamilies: ['oauth'] },
      });
      db.upsertNode({ id: 'openapi:management-spec', type: 'knowledge_article', name: 'Okta Management OpenAPI Spec', source: 'openapi', indexed_at: ts });
      db.insertChunk('endpoint:GET /users', 'Gets users');

      db.upsertNode({ id: 'sdk_method:okta-sdk-nodejs:ListUsers', type: 'sdk_method', name: 'ListUsers', source: 'sdk', indexed_at: ts });
      db.upsertNode({ id: 'sdk:okta-signin-widget:showSignIn', type: 'sdk_method', name: 'showSignIn', source: 'sdk', indexed_at: ts });

      // Legacy file-backed SDK content should not inflate canonical SDK counts.
      db.upsertNode({ id: 'file:okta-sdk-nodejs/src/client.ts', type: 'sdk_method', name: 'client.ts', source: 'sdk', indexed_at: ts });

      // Non-SDK families that leak into canonical prefixes are filtered from the status summary.
      db.upsertNode({ id: 'sdk_method:terraform-provider-okta:Apply', type: 'sdk_method', name: 'Apply', source: 'sdk', indexed_at: ts });
      db.upsertNode({ id: 'sdk_method:samples-js-react:Login', type: 'sdk_method', name: 'Login', source: 'sdk', indexed_at: ts });

      db.upsertManifestSpec('okta-sdk-nodejs', 'openapi.yaml', 'openapi3', 2);
      db.insertManifestGap('unindexed_repo', 'okta-oidc-ios', 'Missing from index', 'high');
      db.upsertEdge({
        from_id: 'sdk_method:okta-sdk-nodejs:ListUsers',
        to_id: 'openapi:management-spec',
        relationship: 'PARITY_GAP',
        confidence: 0.85,
        source: 'openapi',
        detected_at: ts,
      });

      const summary = db.getCoverageSummary();

      expect(summary.sdkFamilies).toEqual([
        { repoName: 'okta-sdk-nodejs', methodCount: 1 },
        { repoName: 'okta-signin-widget', methodCount: 1 },
      ]);
      expect(summary.canonicalSdkMethodCount).toBe(2);
      expect(summary.endpointCoverage).toEqual({ total: 2, withChunks: 1, pct: 50 });
      expect(summary.indexedSpecFamilies).toEqual(['management', 'oauth']);
      expect(summary.indexedSpecFamilyCount).toBe(2);
      expect(summary.repoSpecs).toEqual(['okta-sdk-nodejs']);
      expect(summary.repoSpecCount).toBe(1);
      expect(summary.parityGapCount).toBe(1);
      expect(summary.manifestGapCount).toBe(1);
    });
  });
});

describe('Discovery module', () => {
  describe('discoverSitemapUrls()', () => {
  });
});
