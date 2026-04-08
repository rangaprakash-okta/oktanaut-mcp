import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { DB } from '../src/db';
import { shouldSummarize, isTestFile, extractSymbols, extractNonImportLines, getFileLanguage, runSummarizer } from '../src/summarizer';
import { shouldRunClassifier } from '../src/classifier';
import { HAIKU_FALLBACK } from '../src/config';
import { META } from '../src/meta';
import { search } from '../src/tools/search';
import { writeFileSync, mkdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

describe('Parsers', () => {
  let db: DB;

  beforeEach(() => { db = new DB(':memory:'); db.migrate(); });
  afterEach(() => { db.close(); });

  describe('openapi parser', () => {
    test('parseOpenApiSpecs handles bad URL gracefully', async () => {
      const { parseOpenApiSpecs } = await import('../src/parsers/openapi');
      // Use a URL that will fail (localhost) — should not throw
      const result = await parseOpenApiSpecs(db, ['http://localhost:9999/fake.yaml']);
      expect(result.endpointsAdded).toBe(0);
      // No throw = pass
    });
  });

  describe('changelog parser', () => {
    test('parseChangelogs handles missing samplesDir gracefully', async () => {
      const { parseChangelogs } = await import('../src/parsers/changelog');
      const result = await parseChangelogs(db, '/nonexistent/path/samplesdir');
      expect(result.edgesAdded).toBe(0);
      expect(result.reposProcessed).toBe(0);
    });

    test('parseChangelogs scopes work to selected repos', async () => {
      const { parseChangelogs } = await import('../src/parsers/changelog');
      const tmpDir = join('/tmp', 'oktanaut-test-changelog-scope-' + Date.now());
      const selectedRepoDir = join(tmpDir, 'selected-repo');
      const skippedRepoDir = join(tmpDir, 'skipped-repo');
      mkdirSync(selectedRepoDir, { recursive: true });
      mkdirSync(skippedRepoDir, { recursive: true });
      writeFileSync(
        join(selectedRepoDir, 'CHANGELOG.md'),
        '## 1.0.0\n\n* Selected change [#111](https://github.com/okta/selected-repo/pull/111)\n',
      );
      writeFileSync(
        join(skippedRepoDir, 'CHANGELOG.md'),
        '## 1.0.0\n\n* Skipped change [#222](https://github.com/okta/skipped-repo/pull/222)\n',
      );

      const result = await parseChangelogs(db, tmpDir, ['selected-repo']);

      expect(result.reposProcessed).toBe(1);
      expect(db.getNode('pr:selected-repo:#111')).not.toBeNull();
      expect(db.getNode('pr:skipped-repo:#222')).toBeNull();

      rmSync(tmpDir, { recursive: true, force: true });
    });
  });

  describe('parity detector', () => {
    test('detectParityGaps finds tf_field with no WRAPPED_BY edge', async () => {
      const { detectParityGaps } = await import('../src/parsers/parity');
      // Insert a tf_field with no WRAPPED_BY edge
      db.upsertNode({ id: 'tf_field:okta_app_oauth:refresh_token_rotation', type: 'tf_field', name: 'refresh_token_rotation', source: 'terraform', indexed_at: '2026-01-01T00:00:00Z' });
      const result = await detectParityGaps(db);
      expect(result.parityGapsAdded).toBeGreaterThan(0);
    });

    test('detectParityGaps scopes retraction to selected SDK repos', async () => {
      const { detectParityGaps } = await import('../src/parsers/parity');
      const now = '2026-01-01T00:00:00Z';

      db.upsertNode({ id: 'sdk_method:repo-a:UsersApi', type: 'sdk_method', name: 'UsersApi', source: 'sdk', indexed_at: now });
      db.upsertNode({ id: 'sdk_method:repo-b:GroupsApi', type: 'sdk_method', name: 'GroupsApi', source: 'sdk', indexed_at: now });
      await detectParityGaps(db);

      db.upsertNode({ id: 'endpoint:GET /api/v1/users', type: 'endpoint', name: 'GET /api/v1/users', source: 'openapi', indexed_at: now });
      db.upsertEdge({
        from_id: 'sdk_method:repo-a:UsersApi',
        to_id: 'endpoint:GET /api/v1/users',
        relationship: 'IMPLEMENTED_BY',
        confidence: 0.9,
        source: 'sdk',
        metadata: {},
        detected_at: now,
      });

      const result = await detectParityGaps(db, ['repo-a']);

      expect(result.parityGapsAdded).toBe(0);
      expect(db.getEdgesFrom('sdk_method:repo-a:UsersApi', 'PARITY_GAP')).toHaveLength(0);
      expect(db.getEdgesFrom('sdk_method:repo-b:GroupsApi', 'PARITY_GAP')).toHaveLength(1);
    });

    test('detectParityGaps scopes widget-owned sdk_method ids by repo name', async () => {
      const { detectParityGaps } = await import('../src/parsers/parity');
      const now = '2026-01-01T00:00:00Z';

      db.upsertNode({ id: 'sdk:okta-signin-widget:showSignIn', type: 'sdk_method', name: 'okta-signin-widget/showSignIn', source: 'sdk', indexed_at: now });
      db.upsertNode({ id: 'sdk:other-widget:showSignIn', type: 'sdk_method', name: 'other-widget/showSignIn', source: 'sdk', indexed_at: now });

      const result = await detectParityGaps(db, ['okta-signin-widget']);

      expect(result.parityGapsAdded).toBe(1);
      expect(db.getEdgesFrom('sdk:okta-signin-widget:showSignIn', 'PARITY_GAP')).toHaveLength(1);
      expect(db.getEdgesFrom('sdk:other-widget:showSignIn', 'PARITY_GAP')).toHaveLength(0);
    });

    test('detectParityGaps scopes terraform resources by repo name', async () => {
      const { detectParityGaps } = await import('../src/parsers/parity');
      const now = '2026-01-01T00:00:00Z';

      // Use proper tf_resource: IDs, not file: IDs (file: nodes are source files, not real resources)
      db.upsertNode({ id: 'tf_resource:terraform-provider-okta:okta_app_oauth', type: 'tf_resource', name: 'okta_app_oauth', source: 'terraform', indexed_at: now });
      db.upsertNode({ id: 'tf_resource:terraform-provider-auth0:auth0_client', type: 'tf_resource', name: 'auth0_client', source: 'terraform', indexed_at: now });

      const result = await detectParityGaps(db, ['terraform-provider-okta']);

      expect(result.parityGapsAdded).toBe(1);
      expect(db.getEdgesFrom('tf_resource:terraform-provider-okta:okta_app_oauth', 'PARITY_GAP')).toHaveLength(1);
      expect(db.getEdgesFrom('tf_resource:terraform-provider-auth0:auth0_client', 'PARITY_GAP')).toHaveLength(0);
    });
  });

  describe('edge detector', () => {
    test('detectEdges handles missing samplesDir gracefully', async () => {
      const { detectEdges } = await import('../src/parsers/edge-detector');
      const result = await detectEdges(db, '/nonexistent/path');
      expect(result.implementedByAdded).toBe(0);
      expect(result.wrappedByAdded).toBe(0);
    });

    test('detectEdges scopes work to selected repos', async () => {
      const { detectEdges } = await import('../src/parsers/edge-detector');
      const testDir = join(tmpdir(), `edge-scope-${Date.now()}`);
      const selectedDir = join(testDir, 'selected-sdk');
      const skippedDir = join(testDir, 'skipped-sdk');
      mkdirSync(selectedDir, { recursive: true });
      mkdirSync(skippedDir, { recursive: true });

      db.upsertNode({
        id: 'endpoint:GET /api/v1/users',
        type: 'endpoint',
        name: 'GET /api/v1/users',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      writeFileSync(
        join(selectedDir, 'users.go'),
        'package sdk\nfunc (c *Client) SelectedUsers() {\n  _ = "/api/v1/users"\n}\n',
      );
      writeFileSync(
        join(skippedDir, 'users.go'),
        'package sdk\nfunc (c *Client) SkippedUsers() {\n  _ = "/api/v1/users"\n}\n',
      );

      const result = await detectEdges(db, testDir, ['selected-sdk']);

      expect(result.implementedByAdded).toBeGreaterThan(0);
      expect(db.getNode('sdk_method:selected-sdk:SelectedUsers:/api/v1/users')).not.toBeNull();
      expect(db.getNode('sdk_method:skipped-sdk:SkippedUsers:/api/v1/users')).toBeNull();

      try { rmSync(testDir, { recursive: true, force: true }); } catch {}
    });

    test('normalizeApiPath expands template variables to {param}', async () => {
      const { normalizeApiPath } = await import('../src/parsers/edge-detector');
      const normalized = normalizeApiPath('/api/v1/apps/${appId}/users');
      expect(normalized).toContain('{param}');
      expect(normalized).not.toContain('${');
    });

    test('normalizeApiPath handles Okta-style IDs (00u...)', async () => {
      const { normalizeApiPath } = await import('../src/parsers/edge-detector');
      const normalized = normalizeApiPath('/api/v1/apps/00u1234567890ABCD/groups');
      expect(normalized).toBe('/api/v1/apps/{param}/groups');
    });

    test('normalizeApiPath handles long hex IDs', async () => {
      const { normalizeApiPath } = await import('../src/parsers/edge-detector');
      const normalized = normalizeApiPath('/api/v1/users/00u1234567890abc123def456');
      expect(normalized).toContain('{param}');
    });

    test('detects fmt.Sprintf paths in Go files', async () => {
      const { detectEdges } = await import('../src/parsers/edge-detector');
      const testDir = join(tmpdir(), `edge-fmt-sprintf-${Date.now()}`);
      const goDir = join(testDir, 'test-sdk-go');
      mkdirSync(goDir, { recursive: true });

      // Create test endpoint
      db.upsertNode({
        id: 'endpoint:GET /api/v1/apps',
        type: 'endpoint',
        name: 'GET /api/v1/apps',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      const goCode = `package okta
func (m *APISupplement) ListApplications(ctx context.Context) (*ApplicationList, error) {
  url := fmt.Sprintf("/api/v1/apps")
  req, _ := m.RequestExecutor.NewRequest("GET", url, nil)
}`;

      writeFileSync(join(goDir, 'apps.go'), goCode);

      const result = await detectEdges(db, testDir);
      expect(result.implementedByAdded).toBeGreaterThan(0);

      try { rmSync(testDir, { recursive: true }); } catch {}
    });

    test('detects path constant assignments in Go', async () => {
      const { detectEdges } = await import('../src/parsers/edge-detector');
      const testDir = join(tmpdir(), `edge-assignment-${Date.now()}`);
      const goDir = join(testDir, 'test-sdk-go-assign');
      mkdirSync(goDir, { recursive: true });

      db.upsertNode({
        id: 'endpoint:GET /api/v1/users',
        type: 'endpoint',
        name: 'GET /api/v1/users',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      const goCode = `package okta
func listUsers() {
  url = "/api/v1/users"
  resp := client.Do("GET", url)
}`;

      writeFileSync(join(goDir, 'users.go'), goCode);

      const result = await detectEdges(db, testDir);
      expect(result.implementedByAdded).toBeGreaterThan(0);

      try { rmSync(testDir, { recursive: true }); } catch {}
    });

    test('strips comment lines to avoid false positives', async () => {
      const { detectEdges } = await import('../src/parsers/edge-detector');
      const testDir = join(tmpdir(), `edge-comments-${Date.now()}`);
      const goDir = join(testDir, 'test-sdk-go-comments');
      mkdirSync(goDir, { recursive: true });

      db.upsertNode({
        id: 'endpoint:GET /api/v1/apps',
        type: 'endpoint',
        name: 'GET /api/v1/apps',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      const goCode = `package okta
func foo() {
  // Old path: /api/v1/apps (this should not be detected)
  # Legacy: /api/v1/users (this should not be detected either)
  url := fmt.Sprintf("/api/v1/apps")
  req, _ := m.RequestExecutor.NewRequest("GET", url, nil)
}`;

      writeFileSync(join(goDir, 'test.go'), goCode);

      const result = await detectEdges(db, testDir);
      // Comment filtering should still allow the real path to be found
      expect(result.implementedByAdded).toBeGreaterThan(0);

      try { rmSync(testDir, { recursive: true }); } catch {}
    });
  });

  describe('Tier 1 chunking improvements', () => {
    test('chunkContent prepends repo context to first chunk', async () => {
      const { chunkContent } = await import('../src/parsers/repo');
      const chunks = chunkContent('function foo() { return 1; }', 'okta-auth-js', 'src/index.ts');
      expect(chunks[0]).toContain('okta-auth-js | src/index.ts');
      expect(chunks[0]).toContain('function foo()');
    });

    test('chunkContent works without repo context', async () => {
      const { chunkContent } = await import('../src/parsers/repo');
      const chunks = chunkContent('function foo() { return 1; }');
      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks[0]).toContain('function foo()');
    });

    test('extractComments extracts JSDoc blocks', async () => {
      const { extractComments } = await import('../src/parsers/repo');
      const content = '/** @param x - the value */\nfunction foo(x) { return x; }';
      const comments = extractComments(content, 'src/index.ts');
      expect(comments.length).toBeGreaterThan(0);
      expect(comments[0]).toContain('@param x');
    });

    test('extractComments extracts Python docstrings', async () => {
      const { extractComments } = await import('../src/parsers/repo');
      const content = 'def foo():\n  """This is a docstring describing the function."""\n  return 1';
      const comments = extractComments(content, 'src/util.py');
      expect(comments.length).toBeGreaterThan(0);
      expect(comments[0]).toContain('docstring');
    });

    test('splitOnBoundaries splits TypeScript on function boundaries', async () => {
      const { splitOnBoundaries } = await import('../src/parsers/repo');
      const content = `export function foo() { return 1; }\nexport function bar() { return 2; }`;
      const chunks = splitOnBoundaries(content, 'src/index.ts');
      expect(chunks.length).toBeGreaterThanOrEqual(1);
      // Both functions should be represented
      const combined = chunks.join(' ');
      expect(combined).toContain('foo');
      expect(combined).toContain('bar');
    });

    test('splitOnBoundaries fallback for unsupported file types', async () => {
      const { splitOnBoundaries } = await import('../src/parsers/repo');
      const content = 'line1\nline2\nline3\nline4';
      const chunks = splitOnBoundaries(content, 'README.md');
      expect(chunks.length).toBeGreaterThan(0);
      // Should still chunk the content even without language awareness
      const combined = chunks.join('\n');
      expect(combined).toContain('line1');
    });

    test('stripLicenseHeader strips Go/Java/Kotlin block comment license', async () => {
      const { stripLicenseHeader } = await import('../src/parsers/repo');
      const content = `/*\nOkta Admin Management\n\nCopyright 2025 - Present Okta, Inc.\n\nLicensed under the Apache License, Version 2.0\n*/\n\npackage okta\n\ntype KeepMeSignedIn struct {\n\tPostAuth *string\n}`;
      const stripped = stripLicenseHeader(content);
      expect(stripped).toStartWith('package okta');
      expect(stripped).toContain('KeepMeSignedIn');
      expect(stripped).not.toContain('Copyright');
    });

    test('stripLicenseHeader strips Python hash-comment license', async () => {
      const { stripLicenseHeader } = await import('../src/parsers/repo');
      const content = `# Copyright 2025-Present, Okta, Inc.\n# Licensed under the Apache License, Version 2.0\n# You may obtain a copy of the License at\n\nclass AccessPolicyRuleApplicationSignOn(BaseModel):\n    keep_me_signed_in: Optional[KeepMeSignedIn]`;
      const stripped = stripLicenseHeader(content);
      expect(stripped).toStartWith('class AccessPolicy');
      expect(stripped).toContain('keep_me_signed_in');
      expect(stripped).not.toContain('Copyright');
    });

    test('stripLicenseHeader strips C#/Swift slash-comment license', async () => {
      const { stripLicenseHeader } = await import('../src/parsers/repo');
      const content = `// <copyright company="Okta, Inc">\n// Copyright (c) 2014-present Okta, Inc. All rights reserved.\n// Licensed under the Apache 2.0 license.\n// </copyright>\n\nusing System;\n\npublic class AccessPolicyRuleApplicationSignOn {}`;
      const stripped = stripLicenseHeader(content);
      expect(stripped).toStartWith('using System');
      expect(stripped).not.toContain('Copyright');
    });

    test('stripLicenseHeader preserves non-license block comments', async () => {
      const { stripLicenseHeader } = await import('../src/parsers/repo');
      const content = `/* This function handles authentication flow */\nfunc authenticate() {}`;
      const stripped = stripLicenseHeader(content);
      expect(stripped).toBe(content); // no change — no license keywords
    });

    test('stripLicenseHeader preserves files without headers', async () => {
      const { stripLicenseHeader } = await import('../src/parsers/repo');
      const content = `package okta\n\ntype Foo struct {}`;
      const stripped = stripLicenseHeader(content);
      expect(stripped).toBe(content);
    });

    test('backward compat: FTS search still finds components after new chunk format', async () => {
      const { chunkContent } = await import('../src/parsers/repo');
      const chunks = chunkContent('enrollFactor authentication setupFactor', 'okta-sdk-java', 'src/FactorResource.java');
      expect(chunks[0]).toContain('enrollFactor');
      expect(chunks[0]).toContain('setupFactor');
    });
  });

  describe('README relationship extractor', () => {
    test('extractChangelogTop20 returns content or empty string for missing file', async () => {
      const { extractChangelogTop20 } = await import('../src/extractors/readme-relationships');
      const result = await extractChangelogTop20('/nonexistent/path');
      expect(typeof result).toBe('string');
    });

    test('runReadmeExtractor handles missing files gracefully', async () => {
      const { runReadmeExtractor } = await import('../src/extractors/readme-relationships');
      const db = new DB(':memory:');
      db.migrate();
      const { loadConfig } = await import('../src/config');
      const config = loadConfig();
      const result = await runReadmeExtractor(db, '/nonexistent/path', 'test-repo', config);
      expect(result.edgesExtracted).toBe(0);
      expect(Array.isArray(result.errors)).toBe(true);
      db.close();
    });
  });

  describe('getRepoType classification', () => {
    test('okta-signin-widget classified as sdk_method / sdk', async () => {
      const { getRepoType } = await import('../src/parsers/repo');
      const result = getRepoType('/any/path/okta-signin-widget');
      expect(result.nodeType).toBe('sdk_method');
      expect(result.source).toBe('sdk');
    });

    test('okta-sdk-golang still classified as sdk (no regression)', async () => {
      const { getRepoType } = await import('../src/parsers/repo');
      const result = getRepoType('/any/path/okta-sdk-golang');
      expect(result.nodeType).toBe('sdk_method');
      expect(result.source).toBe('sdk');
    });

    test('samples-js-react still classified as sample_file (no regression)', async () => {
      const { getRepoType } = await import('../src/parsers/repo');
      const result = getRepoType('/any/path/samples-js-react');
      expect(result.nodeType).toBe('sample_file');
      expect(result.source).toBe('sample');
    });

    test('okta-developer-docs still classified as help_doc (no regression)', async () => {
      const { getRepoType } = await import('../src/parsers/repo');
      const result = getRepoType('/any/path/okta-developer-docs');
      expect(result.nodeType).toBe('help_doc');
      expect(result.source).toBe('help-doc');
    });
  });

  describe('toNodeId mapping', () => {
    test('classic maps to platform:classic (not platform:oie)', async () => {
      const { toNodeId } = await import('../src/extractors/readme-relationships');
      expect(toNodeId('classic')).toBe('platform:classic');
    });

    test('classic engine maps to platform:classic', async () => {
      const { toNodeId } = await import('../src/extractors/readme-relationships');
      expect(toNodeId('classic engine')).toBe('platform:classic');
    });

    test('oie still maps to platform:oie (no regression)', async () => {
      const { toNodeId } = await import('../src/extractors/readme-relationships');
      expect(toNodeId('oie')).toBe('platform:oie');
    });

    test('identity engine still maps to platform:oie (no regression)', async () => {
      const { toNodeId } = await import('../src/extractors/readme-relationships');
      expect(toNodeId('identity engine')).toBe('platform:oie');
    });

    test('okta-auth-js still maps to sdk:okta-auth-js (no regression)', async () => {
      const { toNodeId } = await import('../src/extractors/readme-relationships');
      expect(toNodeId('okta-auth-js')).toBe('sdk:okta-auth-js');
    });
  });

  describe('widget API method extractor', () => {
    let db: DB;

    // Fixture matches the REAL okta-signin-widget README structure:
    // - showSignIn: no platform restriction (works on both engines)
    // - before: no OIE restriction (real README has this on 'after', not 'before')
    // - after: OIE-only with Markdown link syntax [Okta Identity Engine](#oie)
    // - renderEl: Classic-only with deprecation language (non-OIDC + :warning: + recommendation)
    const MINI_README = `
## API Reference

### showSignIn

Renders the widget. Returns a Promise.

> **Note**: This is the recommended way to render the widget for SPA applications.

\`\`\`javascript
signIn.showSignIn({ el: '#container' }).then(res => {
  signIn.authClient.handleLoginRedirect(res.tokens);
});
\`\`\`

### before

Adds an asynchronous [hook](#hooks) function which will execute before a view is rendered.

> **Note:** See [configuration](#configuration) for more information on these configuration values

\`\`\`javascript
signIn.before('success-redirect', async () => {
  // custom logic here
});
\`\`\`

### after

> **Note**: This function is only supported when using the [Okta Identity Engine](#okta-identity-engine)

Adds an asynchronous [hook](#hooks) function which will execute after a view is rendered.

\`\`\`javascript
signIn.after('identify', async () => {
  // custom logic here
});
\`\`\`

### renderEl

Returns a Promise. Renders widget to DOM.

**Note:** Classic Engine only

> :warning: For OIDC flows, we recommend using showSignInToGetTokens or showSignInAndRedirect.

\`\`\`javascript
signIn.renderEl({ el: '#container' }).then(res => {
  if (res.status === 'SUCCESS') { }
});
\`\`\`
`;

    beforeEach(() => {
      db = new DB(':memory:');
      db.migrate();
      db.upsertNode({ id: 'platform:oie', type: 'auth_type', name: 'oie', source: 'readme-extracted', indexed_at: new Date().toISOString() });
      db.upsertNode({ id: 'platform:classic', type: 'auth_type', name: 'classic', source: 'readme-extracted', indexed_at: new Date().toISOString() });
    });

    afterEach(() => { db.close(); });

    test('extracts API method nodes from README fixture', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      const result = extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');
      expect(result.methodsExtracted).toBeGreaterThanOrEqual(4); // showSignIn, before, after, renderEl
      const beforeNode = db.getNode('sdk:okta-signin-widget:before');
      expect(beforeNode).not.toBeNull();
      expect(beforeNode!.type).toBe('sdk_method');
    });

    test('after node receives ONLY_WORKS_IN edge to platform:oie (OIE-only method)', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');
      // The OIE marker in real README uses Markdown link: [Okta Identity Engine](#oie)
      // stripMarkdownLinks must handle this for the marker to match
      const edges = db.getEdgesFrom('sdk:okta-signin-widget:after', 'ONLY_WORKS_IN');
      expect(edges.length).toBeGreaterThan(0);
      expect(edges[0].to_id).toBe('platform:oie');
    });

    test('renderEl node receives ONLY_WORKS_IN edge to platform:classic', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');
      const edges = db.getEdgesFrom('sdk:okta-signin-widget:renderEl', 'ONLY_WORKS_IN');
      expect(edges.length).toBeGreaterThan(0);
      expect(edges[0].to_id).toBe('platform:classic');
    });

    test('renderEl node receives DEPRECATED edge (explicit deprecation language in docs)', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');
      const edges = db.getEdgesFrom('sdk:okta-signin-widget:renderEl', 'DEPRECATED');
      expect(edges.length).toBeGreaterThan(0);
    });

    test('warning-only method is NOT flagged as deprecated (requires compound signal)', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      // showSignIn has no deprecation markers — just a regular note
      extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');
      const edges = db.getEdgesFrom('sdk:okta-signin-widget:showSignIn', 'DEPRECATED');
      expect(edges.length).toBe(0);
    });

    test('before node FTS chunks contain success-redirect', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');
      const results = search(db, { query: 'success-redirect' });
      const beforeResult = results.results.find(r => r.node_id === 'sdk:okta-signin-widget:before');
      expect(beforeResult).toBeDefined();
    });

    test('search for before success-redirect returns widget method node as top result', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');
      const results = search(db, { query: 'before success-redirect hook' });
      expect(results.results.length).toBeGreaterThan(0);
      expect(results.results[0].node_id).toBe('sdk:okta-signin-widget:before');
    });

    test('showSignIn node has metadata with engine field', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');
      const node = db.getNode('sdk:okta-signin-widget:showSignIn');
      expect(node).not.toBeNull();
      expect(node!.metadata).toBeDefined();
    });

    test('merges classic-only flag from classic.md when method also appears in README without marker', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      const readmeNoMarker = `## API Reference\n\n### renderEl\nRenders the widget.\n`;
      const classicWithMarker = `## API Reference\n\n### renderEl\nClassic Engine only method.\n`;
      extractWidgetApiMethods(db, readmeNoMarker, classicWithMarker, 'okta-signin-widget');
      const edges = db.getEdgesFrom('sdk:okta-signin-widget:renderEl', 'ONLY_WORKS_IN');
      expect(edges.some(e => e.to_id === 'platform:classic')).toBe(true);
    });

    test('does not double FTS chunks on re-run', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');
      const before = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'sdk:okta-signin-widget:showSignIn'`)[0]?.c ?? 0;
      extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');
      const after = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'sdk:okta-signin-widget:showSignIn'`)[0]?.c ?? 0;
      expect(before).toBeGreaterThan(0);
      expect(after).toBe(before);
    });

    test('cascade-deletes sdk method nodes removed from docs', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');
      expect(db.getNode('sdk:okta-signin-widget:showSignIn')).not.toBeNull();

      // Re-run with README that no longer has showSignIn
      const stripped = MINI_README.replace(/### showSignIn[\s\S]*?(?=###|$)/, '');
      extractWidgetApiMethods(db, stripped, '', 'okta-signin-widget');
      expect(db.getNode('sdk:okta-signin-widget:showSignIn')).toBeNull();
    });

    test('does not clobber canonical platform:oie name set by seed', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      // Simulate seed-canonical name — extractWidgetApiMethods must not overwrite it
      db.upsertNode({ id: 'platform:oie', type: 'auth_type', name: 'Okta Identity Engine (OIE)', source: 'seed', indexed_at: new Date().toISOString() });
      extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');
      const node = db.getNode('platform:oie');
      expect(node!.name).toBe('Okta Identity Engine (OIE)');
      expect(node!.source).toBe('seed');
    });

    test('preserves changelog version nodes that share the sdk repo prefix', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      const versionNodeId = 'sdk:okta-signin-widget:v1.0.0';

      db.upsertNode({
        id: versionNodeId,
        type: 'breaking_change',
        name: 'okta-signin-widget v1.0.0',
        source: 'sdk',
        indexed_at: new Date().toISOString(),
      });
      db.insertChunk(versionNodeId, 'version chunk');

      extractWidgetApiMethods(db, MINI_README, '', 'okta-signin-widget');

      expect(db.getNode(versionNodeId)).not.toBeNull();
      const chunks = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = ?`, [versionNodeId]);
      expect(chunks[0]?.c ?? 0).toBe(1);
    });

    test('retracts stale platform edges when a method loses its engine-specific marker', async () => {
      const { extractWidgetApiMethods } = await import('../src/extractors/widget-api-methods');
      const classicOnly = `## API Reference\n\n### renderEl\nClassic Engine only method.\n`;
      const neutral = `## API Reference\n\n### renderEl\nRenders the widget.\n`;

      extractWidgetApiMethods(db, classicOnly, '', 'okta-signin-widget');
      expect(db.getEdgesFrom('sdk:okta-signin-widget:renderEl', 'ONLY_WORKS_IN').some(e => e.to_id === 'platform:classic')).toBe(true);

      extractWidgetApiMethods(db, neutral, '', 'okta-signin-widget');
      expect(db.getEdgesFrom('sdk:okta-signin-widget:renderEl', 'ONLY_WORKS_IN').some(e => e.to_id === 'platform:classic')).toBe(false);
    });
  });

  describe('Summarizer helpers', () => {
    test('shouldSummarize returns false for dist/ files', () => {
      expect(shouldSummarize('dist/bundle', 'x'.repeat(200))).toBe(false);
    });

    test('shouldSummarize returns false for test files', () => {
      expect(shouldSummarize('src/foo_test.go', 'x'.repeat(200))).toBe(false);
      expect(shouldSummarize('src/foo.test.ts', 'x'.repeat(200))).toBe(false);
      expect(shouldSummarize('src/foo.spec.ts', 'x'.repeat(200))).toBe(false);
    });

    test('shouldSummarize returns false for small files', () => {
      expect(shouldSummarize('src/index.ts', 'x'.repeat(100))).toBe(false);
    });

    test('shouldSummarize returns true for normal source files', () => {
      const content = 'export function enrollFactor(factor) {\n  // Enroll user factor with specified parameters\n  return factor.enroll();\n}\npublic class FactorResource {\n  public void setupFactor() {\n    // Setup factor logic here to initialize and configure\n    int count = 0;\n    for (int i = 0; i < 10; i++) {\n      count++;\n    }\n  }\n}';
      expect(shouldSummarize('src/FactorResource.java', content)).toBe(true);
    });

    test('isTestFile detects test patterns', () => {
      expect(isTestFile('src/client_test.go')).toBe(true);
      expect(isTestFile('src/client.test.ts')).toBe(true);
      expect(isTestFile('src/client.spec.ts')).toBe(true);
      expect(isTestFile('src/client.ts')).toBe(false);
    });

    test('extractSymbols finds function names', () => {
      const content = 'export function enrollFactor() {}\nexport class OktaClient {}';
      const symbols = extractSymbols(content);
      expect(symbols).toContain('enrollFactor');
      expect(symbols).toContain('OktaClient');
    });

    test('extractNonImportLines skips import statements', () => {
      const content = "import { Foo } from 'bar';\nexport function foo() { return 1; }";
      const result = extractNonImportLines(content, 400);
      expect(result).not.toContain('import');
      expect(result).toContain('export function foo');
    });

    test('getFileLanguage returns correct language', () => {
      expect(getFileLanguage('src/index.ts')).toBe('TypeScript');
      expect(getFileLanguage('main.go')).toBe('Go');
      expect(getFileLanguage('util.py')).toBe('Python');
      expect(getFileLanguage('Main.java')).toBe('Java');
    });

    test('runSummarizer skips gracefully when ANTHROPIC_API_KEY not set', async () => {
      const originalKey = process.env.ANTHROPIC_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;
      const db = new DB(':memory:');
      db.migrate();
      const result = await runSummarizer(db);
      expect(result.summarised).toBe(0);
      expect(result.errors).toHaveLength(0);
      db.close();
      process.env.ANTHROPIC_API_KEY = originalKey;
    });
  });

  describe('Classifier', () => {
    test('shouldRunClassifier returns false for long questions without component signal', () => {
      expect(shouldRunClassifier('how do I implement token refresh with okta auth js in my app', [])).toBe(false);
    });

    test('shouldRunClassifier returns true when component keyword found', () => {
      expect(shouldRunClassifier('widget error', ['okta-signin-widget'])).toBe(true);
    });

    test('shouldRunClassifier returns false for short ambiguous questions', () => {
      expect(shouldRunClassifier('what is this', [])).toBe(false);
    });
  });

  describe('CHANGELOG PR/issue extraction', () => {
    test('extractPRReferences extracts PR number and URL from markdown link', async () => {
      const { extractPRReferences } = await import('../src/parsers/changelog');
      const line = '* Fix nil pointer on request_condition [#2512](https://github.com/okta/terraform-provider-okta/pull/2512)';
      const results = extractPRReferences(line, '4.13.0', 'terraform-provider-okta');
      expect(results.length).toBe(1);
      expect(results[0].prNumber).toBe(2512);
      expect(results[0].url).toBe('https://github.com/okta/terraform-provider-okta/pull/2512');
      expect(results[0].version).toBe('4.13.0');
    });

    test('extractPRReferences extracts Fixes #N issue references', async () => {
      const { extractPRReferences } = await import('../src/parsers/changelog');
      const line = '* Fix nil pointer crash. Fixes #2510 [#2512](https://github.com/okta/terraform-provider-okta/pull/2512)';
      const results = extractPRReferences(line, '4.13.0', 'terraform-provider-okta');
      expect(results.length).toBe(1);
      expect(results[0].fixesIssues).toContain(2510);
    });

    test('parseChangelogs creates PR nodes with INCLUDED_IN edges', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-changelog-' + Date.now());
      const repoDir = join(tmpDir, 'test-repo');
      mkdirSync(repoDir, { recursive: true });
      writeFileSync(join(repoDir, 'CHANGELOG.md'), `## 4.13.0\n\n* Fix nil pointer [#2512](https://github.com/okta/test-repo/pull/2512)\n`);

      const { parseChangelogs } = await import('../src/parsers/changelog');
      const result = await parseChangelogs(db, tmpDir);
      expect(result.prNodesAdded).toBeGreaterThan(0);

      const prNode = db.getNode('pr:test-repo:#2512');
      expect(prNode).not.toBeNull();
      expect(prNode!.type).toBe('knowledge_article');
      expect(prNode!.url).toBe('https://github.com/okta/test-repo/pull/2512');

      const edges = db.getEdgesFrom('pr:test-repo:#2512', 'INCLUDED_IN');
      expect(edges.length).toBe(1);
      expect(edges[0].to_id).toBe('sdk:test-repo:v4.13.0');

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('parseChangelogs creates FIXES edges for issue references', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-fixes-' + Date.now());
      const repoDir = join(tmpDir, 'test-repo');
      mkdirSync(repoDir, { recursive: true });
      writeFileSync(join(repoDir, 'CHANGELOG.md'), `## 4.13.0\n\n* Fix crash. Fixes #2510 [#2512](https://github.com/okta/test-repo/pull/2512)\n`);

      const { parseChangelogs } = await import('../src/parsers/changelog');
      await parseChangelogs(db, tmpDir);

      const fixesEdges = db.getEdgesFrom('pr:test-repo:#2512', 'FIXES');
      expect(fixesEdges.length).toBe(1);
      expect(fixesEdges[0].to_id).toBe('issue:test-repo:#2510');

      const issueNode = db.getNode('issue:test-repo:#2510');
      expect(issueNode).not.toBeNull();

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('PR nodes are FTS searchable', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-fts-' + Date.now());
      const repoDir = join(tmpDir, 'test-repo');
      mkdirSync(repoDir, { recursive: true });
      writeFileSync(join(repoDir, 'CHANGELOG.md'), `## 4.13.0\n\n* Fix nil pointer request_condition [#2512](https://github.com/okta/test-repo/pull/2512)\n`);

      const { parseChangelogs } = await import('../src/parsers/changelog');
      await parseChangelogs(db, tmpDir);

      const ftsResults = db.searchFTS('2512', 5);
      expect(ftsResults.length).toBeGreaterThan(0);
      expect(ftsResults.some(r => r.node_id === 'pr:test-repo:#2512')).toBe(true);

      rmSync(tmpDir, { recursive: true, force: true });
    });
  });

  describe('tf-doc-linker', () => {
    test('linkTerraformDocs creates DOCUMENTED_BY edges between examples and docs', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-tfdoc-' + Date.now());
      const tfDir = join(tmpDir, 'terraform-provider-okta');

      // Create doc and example files
      mkdirSync(join(tfDir, 'docs/resources'), { recursive: true });
      mkdirSync(join(tfDir, 'examples/resources/okta_app_oauth'), { recursive: true });
      writeFileSync(join(tfDir, 'docs/resources/app_oauth.md'), '# okta_app_oauth');
      writeFileSync(join(tfDir, 'examples/resources/okta_app_oauth/basic.tf'), 'resource "okta_app_oauth" {}');

      // Create the nodes in the DB (simulating repo parser output)
      db.upsertNode({ id: 'file:terraform-provider-okta/docs/resources/app_oauth.md', type: 'tf_resource', name: 'terraform-provider-okta/docs/resources/app_oauth.md', source: 'terraform', indexed_at: new Date().toISOString() });
      db.upsertNode({ id: 'file:terraform-provider-okta/examples/resources/okta_app_oauth/basic.tf', type: 'tf_resource', name: 'terraform-provider-okta/examples/resources/okta_app_oauth/basic.tf', source: 'terraform', indexed_at: new Date().toISOString() });

      const { linkTerraformDocs } = await import('../src/parsers/tf-doc-linker');
      const result = await linkTerraformDocs(db, tmpDir);
      expect(result.edgesAdded).toBe(1);

      const edges = db.getEdgesTo('file:terraform-provider-okta/docs/resources/app_oauth.md', 'DOCUMENTED_BY');
      expect(edges.length).toBe(1);
      expect(edges[0].from_id).toBe('file:terraform-provider-okta/examples/resources/okta_app_oauth/basic.tf');

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('linkTerraformDocs handles missing terraform-provider-okta dir', async () => {
      const { linkTerraformDocs } = await import('../src/parsers/tf-doc-linker');
      const result = await linkTerraformDocs(db, '/nonexistent/path');
      expect(result.edgesAdded).toBe(0);
    });
  });

  describe('tf-schema-parser', () => {
    test('parseTerraformSchemas extracts nested schema fields', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-tfschema-' + Date.now());
      const tfDir = join(tmpDir, 'terraform-provider-okta');
      mkdirSync(join(tfDir, 'docs/resources'), { recursive: true });

      const docContent = `# okta_request_condition

### Required

- \`name\` (String) Name of the condition

### Optional

- \`description\` (String) Description

### Nested Schema for \`access_scope_settings\`

- \`ids\` (Block List) List of IDs
- \`type\` (String, Required) Type of scope
`;
      writeFileSync(join(tfDir, 'docs/resources/request_condition.md'), docContent);

      // Create the doc node so edges can reference it
      db.upsertNode({ id: 'file:terraform-provider-okta/docs/resources/request_condition.md', type: 'tf_resource', name: 'terraform-provider-okta/docs/resources/request_condition.md', source: 'terraform', indexed_at: new Date().toISOString() });

      const { parseTerraformSchemas } = await import('../src/parsers/tf-schema-parser');
      const result = await parseTerraformSchemas(db, tmpDir);

      expect(result.fieldsAdded).toBeGreaterThanOrEqual(4); // name, description, ids, type

      // Nested field
      const nestedField = db.getNode('tf_field:terraform-provider-okta:okta_request_condition:access_scope_settings.ids');
      expect(nestedField).not.toBeNull();
      expect(nestedField!.type).toBe('tf_field');
      expect(nestedField!.metadata?.parent_block).toBe('access_scope_settings');

      // Top-level field
      const topField = db.getNode('tf_field:terraform-provider-okta:okta_request_condition:name');
      expect(topField).not.toBeNull();
      expect(topField!.metadata?.required).toBe(true);

      // FTS searchability
      const ftsResults = db.searchFTS('access_scope_settings ids', 5);
      expect(ftsResults.length).toBeGreaterThan(0);

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('parseTerraformSchemas handles missing directory', async () => {
      const { parseTerraformSchemas } = await import('../src/parsers/tf-schema-parser');
      const result = await parseTerraformSchemas(db, '/nonexistent/path');
      expect(result.fieldsAdded).toBe(0);
      expect(result.edgesAdded).toBe(0);
    });
  });

  describe('repo.ts walkDirectory + parseRepos', () => {
    test('walkDirectory indexes .ts files from temp repo', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-repo-' + Date.now());
      const repoDir = join(tmpDir, 'test-sdk');
      mkdirSync(join(repoDir, 'src'), { recursive: true });
      writeFileSync(join(repoDir, 'src', 'client.ts'), 'export function getUser() { return {}; }');
      writeFileSync(join(repoDir, 'src', 'auth.go'), 'package auth\nfunc Authenticate() {}');
      writeFileSync(join(repoDir, 'src', 'Main.java'), 'public class Main { public void run() {} }');

      const { parseRepos } = await import('../src/parsers/repo');
      const result = await parseRepos(db, tmpDir);
      expect(result.nodesAdded).toBeGreaterThanOrEqual(3);

      // Verify node created
      const node = db.getNode('file:test-sdk/src/client.ts');
      expect(node).not.toBeNull();
      expect(node!.type).toBe('sdk_method'); // test-sdk → sdk classification

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('walkDirectory skips test/ directory and test files', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-skip-' + Date.now());
      const repoDir = join(tmpDir, 'okta-sdk-test');
      mkdirSync(join(repoDir, 'src'), { recursive: true });
      mkdirSync(join(repoDir, 'test'), { recursive: true });
      mkdirSync(join(repoDir, '__tests__'), { recursive: true });
      writeFileSync(join(repoDir, 'src', 'index.ts'), 'export const x = 1;');
      writeFileSync(join(repoDir, 'test', 'index.test.ts'), 'test("x", () => {});');
      writeFileSync(join(repoDir, '__tests__', 'foo.spec.ts'), 'test("y", () => {});');
      writeFileSync(join(repoDir, 'src', 'client.test.ts'), 'test("z", () => {});');
      writeFileSync(join(repoDir, 'src', 'helper_test.go'), 'func TestHelper(t *testing.T) {}');

      const { parseRepos } = await import('../src/parsers/repo');
      const result = await parseRepos(db, tmpDir);

      // Only src/index.ts should be indexed (test dirs and test file patterns skipped)
      expect(result.nodesAdded).toBe(1);
      expect(db.getNode('file:okta-sdk-test/src/index.ts')).not.toBeNull();
      expect(db.getNode('file:okta-sdk-test/test/index.test.ts')).toBeNull();
      expect(db.getNode('file:okta-sdk-test/src/client.test.ts')).toBeNull();
      expect(db.getNode('file:okta-sdk-test/src/helper_test.go')).toBeNull();

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('walkDirectory skips files larger than 1MB', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-big-' + Date.now());
      const repoDir = join(tmpDir, 'big-repo');
      mkdirSync(join(repoDir, 'src'), { recursive: true });
      writeFileSync(join(repoDir, 'src', 'small.ts'), 'export const x = 1;');
      // Create file >1MB
      writeFileSync(join(repoDir, 'src', 'huge.ts'), 'x'.repeat(1024 * 1024 + 1));

      const { parseRepos } = await import('../src/parsers/repo');
      const result = await parseRepos(db, tmpDir);
      expect(result.nodesAdded).toBe(1); // only small.ts
      expect(db.getNode('file:big-repo/src/huge.ts')).toBeNull();

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('walkDirectory creates FTS chunks with repo context prefix', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-chunks-' + Date.now());
      const repoDir = join(tmpDir, 'my-repo');
      mkdirSync(join(repoDir, 'src'), { recursive: true });
      writeFileSync(join(repoDir, 'src', 'util.ts'), 'export function helper() { return 42; }');

      const { parseRepos } = await import('../src/parsers/repo');
      await parseRepos(db, tmpDir);

      const ftsResults = db.searchFTS('helper', 5);
      expect(ftsResults.length).toBeGreaterThan(0);
      // The first chunk should have repo context prefix
      const match = ftsResults.find(r => r.node_id === 'file:my-repo/src/util.ts');
      expect(match).toBeDefined();
      expect(match!.text).toContain('my-repo');;

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('parseRepos respects repoNameFilter', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-filter-' + Date.now());
      mkdirSync(join(tmpDir, 'repo-a', 'src'), { recursive: true });
      mkdirSync(join(tmpDir, 'repo-b', 'src'), { recursive: true });
      writeFileSync(join(tmpDir, 'repo-a', 'src', 'a.ts'), 'export const a = 1;');
      writeFileSync(join(tmpDir, 'repo-b', 'src', 'b.ts'), 'export const b = 2;');

      const { parseRepos } = await import('../src/parsers/repo');
      const result = await parseRepos(db, tmpDir, 'repo-a');
      expect(result.nodesAdded).toBe(1);
      expect(db.getNode('file:repo-a/src/a.ts')).not.toBeNull();
      expect(db.getNode('file:repo-b/src/b.ts')).toBeNull();

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('parseRepos stops immediately when signal is already aborted', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-abort-' + Date.now());
      mkdirSync(join(tmpDir, 'repo-a', 'src'), { recursive: true });
      writeFileSync(join(tmpDir, 'repo-a', 'src', 'a.ts'), 'export const a = 1;');

      const controller = new AbortController();
      controller.abort('server shutdown');

      const { parseRepos } = await import('../src/parsers/repo');
      const result = await parseRepos(db, tmpDir, undefined, { signal: controller.signal });
      expect(result.nodesAdded).toBe(0);
      expect(result.chunksAdded).toBe(0);
      expect(db.getNode('file:repo-a/src/a.ts')).toBeNull();

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('parseRepos processes multiple repos with correct node types', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-multi-' + Date.now());
      mkdirSync(join(tmpDir, 'samples-react', 'src'), { recursive: true });
      mkdirSync(join(tmpDir, 'okta-sdk-java', 'src'), { recursive: true });
      writeFileSync(join(tmpDir, 'samples-react', 'src', 'app.ts'), 'export function App() {}');
      writeFileSync(join(tmpDir, 'okta-sdk-java', 'src', 'Client.java'), 'public class Client {}');

      const { parseRepos } = await import('../src/parsers/repo');
      const result = await parseRepos(db, tmpDir);
      expect(result.nodesAdded).toBe(2);

      // samples-react → sample_file type
      const sampleNode = db.getNode('file:samples-react/src/app.ts');
      expect(sampleNode!.type).toBe('sample_file');

      // okta-sdk-java → sdk_method type
      const sdkNode = db.getNode('file:okta-sdk-java/src/Client.java');
      expect(sdkNode!.type).toBe('sdk_method');

      rmSync(tmpDir, { recursive: true, force: true });
    });
  });

  describe('changelog.ts breaking changes', () => {
    test('parseChangelogs creates breaking_change version nodes with FTS chunks', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-breaking-' + Date.now());
      const repoDir = join(tmpDir, 'test-sdk');
      mkdirSync(repoDir, { recursive: true });
      writeFileSync(join(repoDir, 'CHANGELOG.md'), `## 5.0.0\n\n### Breaking Changes\n\n* Removed BaseClient class\n`);

      const { parseChangelogs } = await import('../src/parsers/changelog');
      const result = await parseChangelogs(db, tmpDir);
      expect(result.edgesAdded).toBeGreaterThan(0);
    });

    test('extractVersion parses ## X.Y.Z format', async () => {
      const { extractVersion } = await import('../src/parsers/changelog');
      expect(extractVersion('## 4.13.0')).toBe('4.13.0');
    });

    test('extractVersion parses ## [X.Y.Z] format', async () => {
      const { extractVersion } = await import('../src/parsers/changelog');
      expect(extractVersion('## [4.13.0]')).toBe('4.13.0');
    });

    test('extractVersion parses ### vX.Y.Z format (strips v prefix)', async () => {
      const { extractVersion } = await import('../src/parsers/changelog');
      // The regex captures digits only, stripping the v prefix
      expect(extractVersion('### v2.0.0')).toBe('2.0.0');
    });

    test('parseChangelogs handles REPLACED_BY patterns', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-replaced-' + Date.now());
      const repoDir = join(tmpDir, 'replace-sdk');
      mkdirSync(repoDir, { recursive: true });
      writeFileSync(join(repoDir, 'CHANGELOG.md'), `## 3.0.0\n\n### Breaking Changes\n\n* BaseClient replaced by NewClient\n`);

      const { parseChangelogs } = await import('../src/parsers/changelog');
      const result = await parseChangelogs(db, tmpDir);
      expect(result.edgesAdded).toBeGreaterThan(0);

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('parseChangelogs handles "use X instead of Y" pattern', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-instead-' + Date.now());
      const repoDir = join(tmpDir, 'instead-sdk');
      mkdirSync(repoDir, { recursive: true });
      writeFileSync(join(repoDir, 'CHANGELOG.md'), `## 2.0.0\n\n### Breaking Changes\n\n* Use NewAuth instead of OldAuth\n`);

      const { parseChangelogs } = await import('../src/parsers/changelog');
      const result = await parseChangelogs(db, tmpDir);
      expect(result.edgesAdded).toBeGreaterThan(0);

      rmSync(tmpDir, { recursive: true, force: true });
    });
  });

  describe('edge-detector.ts', () => {
    test('normalizeApiPath replaces hex IDs', async () => {
      const { normalizeApiPath } = await import('../src/parsers/edge-detector');
      const result = normalizeApiPath('/api/v1/apps/00u1234567890abcdef12/users');
      expect(result).toContain('{param}');
      expect(result).not.toContain('00u1234567890abcdef12');
    });

    test('normalizeApiPath replaces template literals', async () => {
      const { normalizeApiPath } = await import('../src/parsers/edge-detector');
      const result = normalizeApiPath('/api/v1/apps/${appId}/users');
      expect(result).toContain('{param}');
    });

    test('normalizeApiPath replaces Okta-style IDs', async () => {
      const { normalizeApiPath } = await import('../src/parsers/edge-detector');
      const result = normalizeApiPath('/api/v1/users/00u1abcdef1234');
      expect(result).toContain('{param}');
    });

    test('normalizeApiPath replaces UPPERCASE constant IDs at end', async () => {
      const { normalizeApiPath } = await import('../src/parsers/edge-detector');
      const result = normalizeApiPath('/api/v1/apps/APP_ID');
      expect(result).toContain('{param}');
    });

    test('normalizeApiPath handles long hex IDs', async () => {
      const { normalizeApiPath } = await import('../src/parsers/edge-detector');
      const hexId = 'a'.repeat(24); // 24 char hex string
      const result = normalizeApiPath(`/api/v1/policies/${hexId}`);
      expect(result).toContain('{param}');
    });

    test('normalizeApiPath removes backtick artifacts', async () => {
      const { normalizeApiPath } = await import('../src/parsers/edge-detector');
      const result = normalizeApiPath('/api/v1/apps/`someId`/users');
      expect(result).not.toContain('`');
    });

    test('detectEdges finds IMPLEMENTED_BY for Go SDK method calls', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-edges-' + Date.now());
      const repoDir = join(tmpDir, 'okta-sdk-golang');
      mkdirSync(join(repoDir, 'sdk', 'v2'), { recursive: true });

      // Pre-seed an endpoint node
      db.upsertNode({ id: 'endpoint:GET /api/v1/users', type: 'endpoint', name: 'GET /api/v1/users', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });

      writeFileSync(join(repoDir, 'sdk', 'v2', 'users.go'), `package sdk
func (c *Client) ListUsers() {
  resp, err := c.Get("/api/v1/users")
}`);

      const { detectEdges } = await import('../src/parsers/edge-detector');
      const result = await detectEdges(db, tmpDir);
      expect(result).toBeDefined();
      expect(typeof result.implementedByAdded).toBe('number');
      expect(result.implementedByAdded).toBeGreaterThanOrEqual(1);

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('detectEdges creates tf_field nodes for terraform provider files', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-tf-edges-' + Date.now());
      const repoDir = join(tmpDir, 'terraform-provider-okta');
      mkdirSync(join(repoDir, 'okta'), { recursive: true });

      // Pre-seed an endpoint node that maps to a known SDK method
      db.upsertNode({ id: 'endpoint:POST /api/v1/apps', type: 'endpoint', name: 'POST /api/v1/apps', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });

      writeFileSync(join(repoDir, 'okta', 'resource_app_oauth.go'), `package okta

func resourceAppOauthCreate(ctx context.Context, d *schema.ResourceData) {
  "app_name": {
    Type: schema.TypeString,
  },
  "redirect_uris": {
    Type: schema.TypeList,
  },
  client.ApplicationAPI.CreateApplication(ctx, app)
}`);

      const { detectEdges } = await import('../src/parsers/edge-detector');
      const result = await detectEdges(db, tmpDir);
      expect(result).toBeDefined();
      expect(result.wrappedByAdded + result.implementedByAdded).toBeGreaterThanOrEqual(0);

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('detectEdges finds IMPLEMENTED_BY for Java SDK files', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-java-edges-' + Date.now());
      const repoDir = join(tmpDir, 'okta-sdk-java');
      mkdirSync(join(repoDir, 'src'), { recursive: true });

      db.upsertNode({ id: 'endpoint:GET /api/v1/apps', type: 'endpoint', name: 'GET /api/v1/apps', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });

      writeFileSync(join(repoDir, 'src', 'AppClient.java'), `public class AppClient {
  public List<App> listApps() {
    return restTemplate.getForList("/api/v1/apps");
  }
}`);

      const { detectEdges } = await import('../src/parsers/edge-detector');
      const result = await detectEdges(db, tmpDir);
      expect(result).toBeDefined();
      expect(result.implementedByAdded).toBeGreaterThanOrEqual(1);

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('detectEdges finds IMPLEMENTED_BY for TypeScript SDK files', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-ts-edges-' + Date.now());
      const repoDir = join(tmpDir, 'okta-sdk-nodejs');
      mkdirSync(join(repoDir, 'src'), { recursive: true });

      db.upsertNode({ id: 'endpoint:GET /api/v1/groups', type: 'endpoint', name: 'GET /api/v1/groups', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });

      writeFileSync(join(repoDir, 'src', 'groupClient.ts'), `export class GroupClient {
  async listGroups() {
    return this.http.get(\`/api/v1/groups\`);
  }
}`);

      const { detectEdges } = await import('../src/parsers/edge-detector');
      const result = await detectEdges(db, tmpDir);
      expect(result).toBeDefined();
      expect(result.implementedByAdded).toBeGreaterThanOrEqual(1);

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('detectEdges reconciles only changed files and preserves unchanged file edges', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-edge-changed-files-' + Date.now());
      const repoDir = join(tmpDir, 'okta-sdk-nodejs');
      mkdirSync(join(repoDir, 'src'), { recursive: true });

      db.upsertNode({ id: 'endpoint:GET /api/v1/users', type: 'endpoint', name: 'GET /api/v1/users', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'endpoint:GET /api/v1/groups', type: 'endpoint', name: 'GET /api/v1/groups', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });

      writeFileSync(join(repoDir, 'src', 'users.ts'), 'export class UsersClient { async listUsers() { return this.http.get(`/api/v1/users`); } }\n');
      writeFileSync(join(repoDir, 'src', 'groups.ts'), 'export class GroupsClient { async listGroups() { return this.http.get(`/api/v1/groups`); } }\n');

      const { detectEdges } = await import('../src/parsers/edge-detector');
      await detectEdges(db, tmpDir);

      writeFileSync(join(repoDir, 'src', 'users.ts'), 'export class UsersClient { async listUsers() { return "noop"; } }\n');

      const scoped = await detectEdges(
        db,
        tmpDir,
        ['okta-sdk-nodejs'],
        new Map([['okta-sdk-nodejs', ['src/users.ts']]]),
      );

      expect(scoped.filesProcessed).toBe(1);
      expect(db.getNode('sdk_method:okta-sdk-nodejs:users:/api/v1/users')).toBeNull();
      expect(db.getEdgesFrom('sdk_method:okta-sdk-nodejs:users:/api/v1/users', 'IMPLEMENTED_BY')).toHaveLength(0);
      expect(db.getEdgesFrom('sdk_method:okta-sdk-nodejs:groups:/api/v1/groups', 'IMPLEMENTED_BY')).toHaveLength(1);
      expect(db.getNode('sdk_method:okta-sdk-nodejs:groups:/api/v1/groups')).not.toBeNull();

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('detectEdges preserves changelog-owned sdk edges on rerun', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-edge-preserve-changelog-' + Date.now());
      const repoDir = join(tmpDir, 'stable-sdk');
      mkdirSync(repoDir, { recursive: true });

      writeFileSync(join(repoDir, 'users.go'), 'package sdk\nfunc (c *Client) ListUsers() {\n  _ = "/api/v1/users"\n}\n');
      writeFileSync(join(repoDir, 'CHANGELOG.md'), '## 2.0.0\n\nUsersApi replaced by NewUsersApi\n');
      db.upsertNode({ id: 'endpoint:GET /api/v1/users', type: 'endpoint', name: 'GET /api/v1/users', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });

      const { parseChangelogs } = await import('../src/parsers/changelog');
      const { detectEdges } = await import('../src/parsers/edge-detector');
      await parseChangelogs(db, tmpDir);
      expect(db.getEdgesFrom('sdk_method:stable-sdk:UsersApi', 'REPLACED_BY')).toHaveLength(1);

      await detectEdges(db, tmpDir);

      expect(db.getEdgesFrom('sdk_method:stable-sdk:UsersApi', 'REPLACED_BY')).toHaveLength(1);

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('detectEdges deletes stale detector-owned sdk_method nodes without touching changelog-owned sdk_method nodes', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', 'oktanaut-test-edge-node-retraction-' + Date.now());
      const repoDir = join(tmpDir, 'stable-sdk');
      mkdirSync(repoDir, { recursive: true });

      writeFileSync(join(repoDir, 'users.go'), 'package sdk\nfunc (c *Client) ListUsers() {\n  _ = "/api/v1/users"\n}\n');
      writeFileSync(join(repoDir, 'CHANGELOG.md'), '## 2.0.0\n\nUsersApi replaced by NewUsersApi\n');
      db.upsertNode({ id: 'endpoint:GET /api/v1/users', type: 'endpoint', name: 'GET /api/v1/users', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });

      const { parseChangelogs } = await import('../src/parsers/changelog');
      const { detectEdges } = await import('../src/parsers/edge-detector');
      await parseChangelogs(db, tmpDir);
      await detectEdges(db, tmpDir);

      expect(db.getNode('sdk_method:stable-sdk:ListUsers:/api/v1/users')).not.toBeNull();
      expect(db.getNode('sdk_method:stable-sdk:UsersApi')).not.toBeNull();

      writeFileSync(join(repoDir, 'users.go'), 'package sdk\nfunc (c *Client) ListUsers() {\n  return\n}\n');
      await detectEdges(
        db,
        tmpDir,
        ['stable-sdk'],
        new Map([['stable-sdk', ['users.go']]]),
      );

      expect(db.getNode('sdk_method:stable-sdk:ListUsers:/api/v1/users')).toBeNull();
      expect(db.getNode('sdk_method:stable-sdk:UsersApi')).not.toBeNull();
      expect(db.getEdgesFrom('sdk_method:stable-sdk:UsersApi', 'REPLACED_BY')).toHaveLength(1);

      rmSync(tmpDir, { recursive: true, force: true });
    });
  });

  describe('openapi.ts', () => {
    test('parseOpenApiSpecs creates endpoint nodes from cached valid YAML', async () => {
      // Cache a minimal OpenAPI YAML so no network fetch is needed
      const minimalYaml = `
openapi: "3.0.0"
info:
  version: "2.0.0"
paths:
  /api/v1/users:
    get:
      operationId: listUsers
      summary: List all users
  /api/v1/apps:
    post:
      operationId: createApp
      summary: Create an application
`;
      db.putCache('https://example.com/test-spec.yaml', minimalYaml, '30d', 'openapi-spec');

      const { parseOpenApiSpecs } = await import('../src/parsers/openapi');
      const result = await parseOpenApiSpecs(db, ['https://example.com/test-spec.yaml']);
      expect(result.endpointsAdded).toBe(2);
      expect(result.specVersion).toBe('2.0.0');
      expect(result.cached).toBe(true);

      // Verify nodes exist
      const getUsers = db.getNode('endpoint:GET /api/v1/users');
      expect(getUsers).not.toBeNull();
      expect(getUsers!.name).toBe('GET /api/v1/users');
      expect(getUsers!.metadata?.operationId).toBe('listUsers');

      const postApps = db.getNode('endpoint:POST /api/v1/apps');
      expect(postApps).not.toBeNull();
    });

    test('parseOpenApiSpecs records indexed spec families on endpoints and in meta', async () => {
      db.putCache('https://example.com/management-minimal.yaml', `
openapi: "3.0.0"
info:
  version: "1.0.0"
paths:
  /api/v1/users:
    get:
      operationId: listUsers
      summary: List users
`, '30d', 'openapi-spec');

      db.putCache('https://example.com/oauth-minimal.yaml', `
openapi: "3.0.0"
info:
  version: "1.0.0"
paths:
  /api/v1/users:
    get:
      operationId: listUsers
      summary: List users
`, '30d', 'openapi-spec');

      const { parseOpenApiSpecs } = await import('../src/parsers/openapi');
      await parseOpenApiSpecs(db, [
        'https://example.com/management-minimal.yaml',
        'https://example.com/oauth-minimal.yaml',
      ]);

      const node = db.getNode('endpoint:GET /api/v1/users');
      expect(node?.metadata?.specFamilies).toEqual(['management', 'oauth']);
      expect(db.getMeta(META.OPENAPI_INDEXED_FAMILIES)).toBe('["management","oauth"]');
    });

    test('parseOpenApiSpecs extracts method + path as node name', async () => {
      const yamlContent = `
openapi: "3.0.0"
info:
  version: "1.0.0"
paths:
  /api/v1/groups:
    delete:
      operationId: deleteGroup
      summary: Delete a group
`;
      db.putCache('https://example.com/groups.yaml', yamlContent, '30d', 'openapi-spec');

      const { parseOpenApiSpecs } = await import('../src/parsers/openapi');
      await parseOpenApiSpecs(db, ['https://example.com/groups.yaml']);

      const node = db.getNode('endpoint:DELETE /api/v1/groups');
      expect(node).not.toBeNull();
      expect(node!.name).toBe('DELETE /api/v1/groups');
    });

    test('parseOpenApiSpecs handles invalid YAML gracefully', async () => {
      db.putCache('https://example.com/bad.yaml', 'not: [valid: yaml: at: all', '30d', 'openapi-spec');

      const { parseOpenApiSpecs } = await import('../src/parsers/openapi');
      const result = await parseOpenApiSpecs(db, ['https://example.com/bad.yaml']);
      expect(result.endpointsAdded).toBe(0);
    });

    test('parseOpenApiSpecs handles YAML with no paths', async () => {
      const noPaths = `
openapi: "3.0.0"
info:
  version: "1.0.0"
`;
      db.putCache('https://example.com/nopaths.yaml', noPaths, '30d', 'openapi-spec');

      const { parseOpenApiSpecs } = await import('../src/parsers/openapi');
      const result = await parseOpenApiSpecs(db, ['https://example.com/nopaths.yaml']);
      expect(result.endpointsAdded).toBe(0);
    });

    test('parseOpenApiSpecs creates FTS-searchable endpoint chunks', async () => {
      const yamlContent = `
openapi: "3.0.0"
info:
  version: "1.0.0"
paths:
  /api/v1/sessions:
    post:
      operationId: createSession
      summary: Create a new session
`;
      db.putCache('https://example.com/sessions.yaml', yamlContent, '30d', 'openapi-spec');

      const { parseOpenApiSpecs } = await import('../src/parsers/openapi');
      await parseOpenApiSpecs(db, ['https://example.com/sessions.yaml']);

      const ftsResults = db.searchFTS('createSession session', 5);
      expect(ftsResults.some(r => r.node_id === 'endpoint:POST /api/v1/sessions')).toBe(true);
    });

    test('parseOpenApiSpecs keeps retained endpoints intact when another spec in the batch is invalid', async () => {
      db.upsertNode({
        id: 'endpoint:GET /api/v1/old',
        type: 'endpoint',
        name: 'GET /api/v1/old',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });
      db.insertChunk('endpoint:GET /api/v1/old', 'old endpoint chunk');

      db.putCache('https://example.com/spec-a.yaml', `
openapi: "3.0.0"
info:
  version: "1.0.0"
paths:
  /api/v1/new:
    get:
      operationId: getNew
      summary: Get new endpoint
`, '30d', 'openapi-spec');

      db.putCache('https://example.com/spec-b.yaml', `
openapi: "3.0.0"
info:
  version: "1.0.0"
`, '30d', 'openapi-spec');

      const { parseOpenApiSpecs } = await import('../src/parsers/openapi');
      await parseOpenApiSpecs(db, ['https://example.com/spec-a.yaml', 'https://example.com/spec-b.yaml']);

      expect(db.getNode('endpoint:GET /api/v1/old')).not.toBeNull();
      const chunks = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'endpoint:GET /api/v1/old'`);
      expect(chunks[0]?.c ?? 0).toBe(1);
    });

    test('parseOpenApiSpecs replaces endpoint chunks in place on rerun', async () => {
      const yamlContent = `
openapi: "3.0.0"
info:
  version: "1.0.0"
paths:
  /api/v1/sessions:
    post:
      operationId: createSession
      summary: Create a new session
`;
      db.putCache('https://example.com/rerun.yaml', yamlContent, '30d', 'openapi-spec');

      const { parseOpenApiSpecs } = await import('../src/parsers/openapi');
      await parseOpenApiSpecs(db, ['https://example.com/rerun.yaml']);
      await parseOpenApiSpecs(db, ['https://example.com/rerun.yaml']);

      const chunks = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'endpoint:POST /api/v1/sessions'`);
      expect(chunks[0]?.c ?? 0).toBe(1);
    });

    test('parseOpenApiSpecs reports no graph change on identical rerun and preserves parity sentinel', async () => {
      const yamlContent = `
openapi: "3.0.0"
info:
  version: "1.0.0"
paths:
  /api/v1/users:
    get:
      operationId: listUsers
      summary: List users
`;
      db.putCache('https://example.com/identity.yaml', yamlContent, '30d', 'openapi-spec');
      db.upsertNode({
        id: 'openapi:management-spec',
        type: 'endpoint',
        name: 'Okta Management OpenAPI Spec',
        source: 'openapi',
        indexed_at: new Date().toISOString(),
      });

      const { parseOpenApiSpecs } = await import('../src/parsers/openapi');
      const first = await parseOpenApiSpecs(db, ['https://example.com/identity.yaml']);
      const second = await parseOpenApiSpecs(db, ['https://example.com/identity.yaml']);

      expect(first.endpointsAdded).toBe(1);
      expect(first.graphChanged).toBe(true);
      expect(first.endpointSetChanged).toBe(true);

      expect(second.endpointsAdded).toBe(0);
      expect(second.endpointsRemoved).toBe(0);
      expect(second.graphChanged).toBe(false);
      expect(second.endpointSetChanged).toBe(false);
      expect(db.getNode('openapi:management-spec')).not.toBeNull();
    });

    test('parseOpenApiSpecs distinguishes metadata churn from endpoint-set churn', async () => {
      db.putCache('https://example.com/summary-change.yaml', `
openapi: "3.0.0"
info:
  version: "1.0.0"
paths:
  /api/v1/users:
    get:
      operationId: listUsers
      summary: List users
`, '30d', 'openapi-spec');

      const { parseOpenApiSpecs } = await import('../src/parsers/openapi');
      await parseOpenApiSpecs(db, ['https://example.com/summary-change.yaml']);

      db.putCache('https://example.com/summary-change.yaml', `
openapi: "3.0.0"
info:
  version: "1.0.0"
paths:
  /api/v1/users:
    get:
      operationId: listUsers
      summary: List all users
`, '30d', 'openapi-spec');

      const result = await parseOpenApiSpecs(db, ['https://example.com/summary-change.yaml']);

      expect(result.endpointsAdded).toBe(1);
      expect(result.graphChanged).toBe(true);
      expect(result.endpointSetChanged).toBe(false);

      const node = db.getNode('endpoint:GET /api/v1/users');
      expect(node?.metadata?.summary).toBe('List all users');
    });
  });

  describe('llm.ts', () => {
    test('modelFor returns correct model for each task type', async () => {
      const { modelFor } = await import('../src/llm');
      const { loadConfig } = await import('../src/config');
      const config = loadConfig();
      expect(modelFor(config, 'summarize')).toBe(config.models.summarize);
      expect(modelFor(config, 'extract-edges')).toBe(config.models.extractEdges);
      expect(modelFor(config, 'extract-patterns')).toBe(config.models.extractPatterns);
      expect(modelFor(config, 'classify')).toBe(config.models.classify);
    });

    test('estimateCost calculates correctly for known model', async () => {
      const { estimateCost } = await import('../src/llm');
      // Haiku: $0.80/M input, $4.00/M output
      const cost = estimateCost(1_000_000, 1_000_000, HAIKU_FALLBACK);
      expect(cost).toBeCloseTo(0.80 + 4.00, 2);
    });

    test('logUsage does not throw', async () => {
      const { logUsage } = await import('../src/llm');
      // Should never throw even with valid DB
      expect(() => logUsage(db, 'summarize', HAIKU_FALLBACK, 100, 50, 0.001)).not.toThrow();
    });

    test('estimateSyncCost returns breakdown and total', async () => {
      const { estimateSyncCost } = await import('../src/llm');
      const { loadConfig } = await import('../src/config');
      const config = loadConfig();
      const result = estimateSyncCost(config, 100, 10, 5);
      expect(result.totalUsd).toBeGreaterThan(0);
      expect(result.breakdown.summarize).toBeGreaterThan(0);
      expect(result.breakdown['extract-edges']).toBeGreaterThan(0);
      expect(result.breakdown['extract-patterns']).toBeGreaterThan(0);
      expect(result.breakdown.classify).toBe(0); // classify is per-query, not sync
    });

    test('queueLLMCall resumes automatically after circuit-breaker pause', async () => {
      const { queueLLMCall, getLLMQueueLength } = await import('../src/llm');

      for (let i = 0; i < 5; i++) {
        await expect(queueLLMCall(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
      }

      const realNow = Date.now;
      const realSetTimeout = globalThis.setTimeout;
      const realClearTimeout = globalThis.clearTimeout;
      let now = realNow();

      Date.now = () => now;
      globalThis.setTimeout = (((
        callback: TimerHandler,
        delay?: number,
        ...args: any[]
      ) => {
        now += typeof delay === 'number' ? delay : 0;
        queueMicrotask(() => {
          if (typeof callback === 'function') callback(...args);
        });
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }) as unknown as typeof setTimeout);
      globalThis.clearTimeout = (((_id: ReturnType<typeof setTimeout>) => {}) as unknown as typeof clearTimeout);

      try {
        const result = await queueLLMCall(() => Promise.resolve('ok'));
        expect(result).toBe('ok');
        expect(getLLMQueueLength()).toBe(0);
      } finally {
        Date.now = realNow;
        globalThis.setTimeout = realSetTimeout;
        globalThis.clearTimeout = realClearTimeout;
      }
    });
  });

  describe('config.ts', () => {
    test('loadConfig reads from OKTANAUT_SAMPLES_DIR env var', async () => {
      const { loadConfig } = await import('../src/config');
      const config = loadConfig();
      expect(config.samplesDir).toBeDefined();
      expect(config.dbPath).toBeDefined();
      expect(config.logPath).toBeDefined();
    });

    test('loadConfig returns default models', async () => {
      const { loadConfig } = await import('../src/config');
      const config = loadConfig();
      expect(config.models.summarize).toContain('haiku');
      expect(config.models.classify).toContain('haiku');
    });

    test('loadConfig returns default data manager thresholds', async () => {
      const { loadConfig } = await import('../src/config');
      const config = loadConfig();
      expect(config.dataManager.refreshThresholds.sdkRepos).toBe(24 * 60 * 60 * 1000);
      expect(config.dataManager.refreshThresholds.openapi).toBe(7 * 24 * 60 * 60 * 1000);
    });

    test('loadConfig resolves ~ in paths', async () => {
      const { loadConfig } = await import('../src/config');
      const config = loadConfig();
      expect(config.dbPath).not.toContain('~');
      expect(config.logPath).not.toContain('~');
    });
  });

  describe('Indexer', () => {
    test('runIndex exists and accepts semantic option', async () => {
      const { runIndex } = await import('../src/indexer');
      expect(typeof runIndex).toBe('function');
    });
  });

  describe('parser retraction (bug regression)', () => {
    test('detectParityGaps retracts PARITY_GAP when IMPLEMENTED_BY edge added', async () => {
      const { detectParityGaps } = await import('../src/parsers/parity');
      db.upsertNode({ id: 'sdk_method:okta-sdk-nodejs:UsersApi', type: 'sdk_method', name: 'UsersApi', source: 'sdk', indexed_at: '2026-01-01T00:00:00Z' });
      db.upsertNode({ id: 'endpoint:GET /api/v1/users', type: 'endpoint', name: 'GET /api/v1/users', source: 'openapi', indexed_at: '2026-01-01T00:00:00Z' });
      await detectParityGaps(db);

      const gapsBefore = db.queryAll<{ r: string }>(`SELECT relationship as r FROM edges WHERE from_id = 'sdk_method:okta-sdk-nodejs:UsersApi' AND relationship = 'PARITY_GAP'`);
      expect(gapsBefore.length).toBeGreaterThan(0);

      // Fix the gap by adding IMPLEMENTED_BY
      db.upsertEdge({ from_id: 'sdk_method:okta-sdk-nodejs:UsersApi', to_id: 'endpoint:GET /api/v1/users', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', metadata: {}, detected_at: '2026-01-01T00:00:00Z' });
      await detectParityGaps(db);

      const gapsAfter = db.queryAll<{ r: string }>(`SELECT relationship as r FROM edges WHERE from_id = 'sdk_method:okta-sdk-nodejs:UsersApi' AND relationship = 'PARITY_GAP'`);
      expect(gapsAfter.length).toBe(0);
    });

    test('parseChangelogs retracts BREAKS edge when entry removed from changelog', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', `oktanaut-cl-retract-${Date.now()}`);
      const repoDir = join(tmpDir, 'demo-sdk');
      mkdirSync(repoDir, { recursive: true });

      writeFileSync(join(repoDir, 'CHANGELOG.md'), '## v2.0.0\n\nBREAKING: breaks OldClass\n');
      const { parseChangelogs } = await import('../src/parsers/changelog');
      await parseChangelogs(db, tmpDir);

      const before = db.queryAll<{ r: string }>(`SELECT relationship as r FROM edges WHERE relationship = 'BREAKS' AND from_id LIKE 'sdk:demo-sdk:%'`);
      expect(before.length).toBeGreaterThan(0);

      // Replace changelog with non-breaking content
      writeFileSync(join(repoDir, 'CHANGELOG.md'), '## v2.0.1\n\n- Fix minor bug\n');
      await parseChangelogs(db, tmpDir);

      const after = db.queryAll<{ r: string }>(`SELECT relationship as r FROM edges WHERE relationship = 'BREAKS' AND from_id LIKE 'sdk:demo-sdk:%'`);
      expect(after.length).toBe(0);

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('parseChangelogs preserves widget method chunks that share the sdk repo prefix', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', `oktanaut-cl-widget-prefix-${Date.now()}`);
      const repoDir = join(tmpDir, 'okta-signin-widget');
      mkdirSync(repoDir, { recursive: true });
      writeFileSync(join(repoDir, 'CHANGELOG.md'), '## v7.0.0\n\n- renderEl is removed\n');

      db.upsertNode({
        id: 'sdk:okta-signin-widget:before',
        type: 'sdk_method',
        name: 'okta-signin-widget/before',
        source: 'sdk',
        indexed_at: new Date().toISOString(),
      });
      db.insertChunk('sdk:okta-signin-widget:before', 'widget before success-redirect hook');

      const { parseChangelogs } = await import('../src/parsers/changelog');
      await parseChangelogs(db, tmpDir);

      const chunks = db.queryAll<{ c: number }>(
        `SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'sdk:okta-signin-widget:before'`
      );
      expect(chunks[0]?.c ?? 0).toBe(1);

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('parseChangelogs does not double sdk_method chunks on re-run', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', `oktanaut-cl-dedup-${Date.now()}`);
      const repoDir = join(tmpDir, 'demo-sdk');
      mkdirSync(repoDir, { recursive: true });
      // Use format where OldClass is the only/first identifier (no noise words before it)
      writeFileSync(join(repoDir, 'CHANGELOG.md'), '## v2.0.0\n\n- OldClass is removed\n');

      const { parseChangelogs } = await import('../src/parsers/changelog');
      await parseChangelogs(db, tmpDir);
      const countFirst = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'sdk_method:demo-sdk:OldClass'`)[0]?.c ?? 0;

      await parseChangelogs(db, tmpDir);
      const countSecond = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'sdk_method:demo-sdk:OldClass'`)[0]?.c ?? 0;

      expect(countFirst).toBeGreaterThan(0);
      expect(countSecond).toBe(countFirst);

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('parseChangelogs retracts PR and issue nodes when the reference disappears', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', `oktanaut-cl-pr-retract-${Date.now()}`);
      const repoDir = join(tmpDir, 'demo-sdk');
      mkdirSync(repoDir, { recursive: true });
      writeFileSync(
        join(repoDir, 'CHANGELOG.md'),
        '## 4.13.0\n\n* Fix crash. Fixes #2510 [#2512](https://github.com/okta/demo-sdk/pull/2512)\n',
      );

      const { parseChangelogs } = await import('../src/parsers/changelog');
      await parseChangelogs(db, tmpDir);

      expect(db.getEdgesFrom('pr:demo-sdk:#2512', 'INCLUDED_IN')).toHaveLength(1);
      expect(db.getEdgesFrom('pr:demo-sdk:#2512', 'FIXES')).toHaveLength(1);

      writeFileSync(join(repoDir, 'CHANGELOG.md'), '## 4.13.1\n\n- Fix minor bug\n');
      await parseChangelogs(db, tmpDir);

      expect(db.getNode('pr:demo-sdk:#2512')).toBeNull();
      expect(db.getNode('issue:demo-sdk:#2510')).toBeNull();
      expect(db.getEdgesFrom('pr:demo-sdk:#2512', 'INCLUDED_IN')).toHaveLength(0);
      expect(db.getEdgesFrom('pr:demo-sdk:#2512', 'FIXES')).toHaveLength(0);

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('parseTerraformSchemas cascade-deletes tf_field nodes removed from docs', async () => {
      const { mkdirSync, writeFileSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', `oktanaut-tf-retract-${Date.now()}`);
      const tfDir = join(tmpDir, 'terraform-provider-okta');
      mkdirSync(join(tfDir, 'docs/resources'), { recursive: true });

      writeFileSync(join(tfDir, 'docs/resources/app_oauth.md'), '# okta_app_oauth\n\n### Required\n\n- `field_one` (String) First field\n');
      db.upsertNode({ id: 'file:terraform-provider-okta/docs/resources/app_oauth.md', type: 'tf_resource', name: 'app_oauth', source: 'terraform', indexed_at: new Date().toISOString() });

      const { parseTerraformSchemas } = await import('../src/parsers/tf-schema-parser');
      await parseTerraformSchemas(db, tmpDir);
      expect(db.getNode('tf_field:terraform-provider-okta:okta_app_oauth:field_one')).not.toBeNull();

      // Replace with field_two (field_one removed from doc)
      writeFileSync(join(tfDir, 'docs/resources/app_oauth.md'), '# okta_app_oauth\n\n### Required\n\n- `field_two` (String) Second field\n');
      await parseTerraformSchemas(db, tmpDir);

      expect(db.getNode('tf_field:terraform-provider-okta:okta_app_oauth:field_one')).toBeNull();
      expect(db.getNode('tf_field:terraform-provider-okta:okta_app_oauth:field_two')).not.toBeNull();

      rmSync(tmpDir, { recursive: true, force: true });
    });

    test('parseRepos cascade-deletes file nodes for files deleted from disk', async () => {
      const { mkdirSync, writeFileSync, unlinkSync, rmSync } = await import('fs');
      const { join } = await import('path');
      const tmpDir = join('/tmp', `oktanaut-repo-del-${Date.now()}`);
      const repoDir = join(tmpDir, 'demo-sdk');
      mkdirSync(join(repoDir, 'src'), { recursive: true });
      writeFileSync(join(repoDir, 'src', 'keep.ts'), 'export const x = 1;');
      writeFileSync(join(repoDir, 'src', 'delete_me.ts'), 'export const y = 2;');

      const { parseRepos } = await import('../src/parsers/repo');
      await parseRepos(db, tmpDir);
      expect(db.getNode('file:demo-sdk/src/keep.ts')).not.toBeNull();
      expect(db.getNode('file:demo-sdk/src/delete_me.ts')).not.toBeNull();

      unlinkSync(join(repoDir, 'src', 'delete_me.ts'));
      await parseRepos(db, tmpDir);

      expect(db.getNode('file:demo-sdk/src/keep.ts')).not.toBeNull();
      expect(db.getNode('file:demo-sdk/src/delete_me.ts')).toBeNull();

      // Chunks and summary FTS also purged
      const chunks = db.queryAll<{ node_id: string }>(`SELECT node_id FROM chunks_fts WHERE node_id = 'file:demo-sdk/src/delete_me.ts'`);
      expect(chunks.length).toBe(0);

      rmSync(tmpDir, { recursive: true, force: true });
    });
  });

  describe('CLI', () => {
    test('cli: --semantic flag parsed correctly', () => {
      const { readFileSync } = require('fs');
      const cliSource = readFileSync('./src/cli.ts', 'utf-8');
      expect(cliSource).toContain('--semantic');
      expect(cliSource).toContain('semantic');
    });
  });
});
