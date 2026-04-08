/**
 * SDK Family Match Coverage Tests — one test per repo from REPO_SEEDS.
 *
 * Verifies that the enforcer's checkSDKFamilyMatch correctly extracts
 * SDK/repo names from node_id fields (format: file:{repoName}/{path}).
 *
 * This test was added after discovering that checkSDKFamilyMatch was
 * looking for an explicit `sdk` field on search results that never existed
 * in real search output — causing every SDK-specific query to be blocked
 * with SDK_FAMILY_MISMATCH. The fix extracts the repo name from node_id.
 *
 * 76 repos → 76+ tests (one per repo, plus edge cases).
 */
import { expect, test, describe } from 'bun:test';
import { runStructuralChecks } from '../../src/enforcer/structural-checks';
import type { ValidationInput } from '../../src/enforcer/types';

// All 76 repos from src/seeds/repo-tiers.ts with their categories.
// Format: [repoName, isOktaNamed] — isOktaNamed means the repo matches okta-* or terraform-provider-okta*
const REPOS: Array<[string, boolean]> = [
  // Active tier (23)
  ['okta-angular', true],
  ['okta-client-javascript', true],
  ['okta-client-python', true],
  ['okta-developer-docs', true],
  ['okta-governance-sdk-golang', true],
  ['okta-jwt-verifier-golang', true],
  ['okta-jwt-verifier-java', true],
  ['okta-mobile-kotlin', true],
  ['okta-react', true],
  ['okta-sdk-dotnet', true],
  ['okta-sdk-golang', true],
  ['okta-sdk-java', true],
  ['okta-sdk-nodejs', true],
  ['okta-sdk-python', true],
  ['okta-signin-widget', true],
  ['okta-vue', true],
  ['terraform-provider-okta', true],
  ['okta-mcp-server', true],
  ['okta-management-openapi-spec', true],
  ['terraform-provider-oktapam', true],
  ['customer-detections', false],
  ['workflows-templates', false],

  // Moderate tier (21)
  ['okta-aspnet', true],
  ['okta-auth-js', true],
  ['okta-auth-swift', true],
  ['okta-devices-kotlin', true],
  ['okta-idx-dotnet', true],
  ['okta-jwt-verifier-python', true],
  ['okta-mobile-swift', true],
  ['okta-oidc-middleware', true],
  ['okta-spring-boot', true],
  ['samples-java-spring', false],
  ['samples-js-angular', false],
  ['samples-js-vue', false],
  ['samples-ios', false],
  ['okta-aws-cli', true],
  ['okta-cli', true],
  ['okta-commons-java', true],
  ['okta-powershell-cli', true],
  ['okta-utils-swift', true],
  ['okta-pki', true],
  ['okta-help', true],

  // Low tier (25)
  ['okta-auth-dotnet', true],
  ['okta-auth-java', true],
  ['okta-devices-swift', true],
  ['okta-hooks-sdk-java', true],
  ['okta-idx-android', true],
  ['okta-idx-java', true],
  ['okta-jwt-verifier-js', true],
  ['okta-react-native', true],
  ['okta-sdk-swift', true],
  ['samples-android', false],
  ['samples-blazor', false],
  ['samples-js-react', false],
  ['samples-js-react-native', false],
  ['samples-nodejs-express-4', false],
  ['samples-xamarin', false],
  ['okta-cli-client', true],
  ['okta-sdk-abstractions-dotnet', true],
  ['okta-java-parent', true],
  ['okta-oidc-tck', true],
  ['okta-oidc-xamarin', true],
  ['okta-ocsf-syslog', true],
  ['okta-ios-jwt', true],
  ['okta-oidc-android', true],

  // Frozen tier (10)
  ['okta-idx-swift', true],
  ['samples-aspnet', false],
  ['samples-aspnet-webforms', false],
  ['samples-aspnetcore', false],
  ['samples-golang', false],
  ['samples-java-micronaut', false],
  ['samples-java-servlet', false],
  ['samples-js-angular-1', false],
  ['samples-php', false],
  ['samples-python-flask', false],
];

// Synthetic file paths per repo type for realistic node_ids
function syntheticPath(repo: string): string {
  if (repo.startsWith('terraform-provider')) return 'okta/resource_okta_app.go';
  if (repo.includes('-sdk-golang') || repo.includes('-verifier-golang') || repo.includes('-governance-sdk')) return 'okta/users.go';
  if (repo.includes('-sdk-java') || repo.includes('-java') || repo.includes('-spring')) return 'src/main/java/com/okta/sdk/Client.java';
  if (repo.includes('-sdk-python') || repo.includes('-python') || repo.includes('-flask')) return 'okta/client.py';
  if (repo.includes('-sdk-dotnet') || repo.includes('-dotnet') || repo.includes('-aspnet') || repo.includes('-xamarin') || repo.includes('-blazor')) return 'src/Okta.Sdk/OktaClient.cs';
  if (repo.includes('-sdk-nodejs') || repo.includes('-js') || repo.includes('-auth-js') || repo.includes('-angular') || repo.includes('-react') || repo.includes('-vue') || repo.includes('-widget')) return 'src/index.ts';
  if (repo.includes('-swift') || repo.includes('-ios')) return 'Sources/OktaAuth/OktaAuth.swift';
  if (repo.includes('-kotlin') || repo.includes('-android')) return 'src/main/kotlin/com/okta/sdk/Auth.kt';
  if (repo.includes('-powershell')) return 'src/OktaModule.psm1';
  if (repo.includes('-cli')) return 'cmd/root.go';
  if (repo.includes('samples-nodejs')) return 'server.js';
  if (repo.includes('samples-php')) return 'index.php';
  if (repo.includes('samples-golang')) return 'main.go';
  return 'README.md';
}

/**
 * Helper: build a minimal valid search result with a given repo's node_id.
 * No explicit `sdk` field — this tests the real-world code path.
 */
function makeSearchResult(repo: string) {
  return {
    verdict: 'CONFIRMED' as const,
    results: [{
      node_id: `file:${repo}/${syntheticPath(repo)}`,
      name: repo,
      type: 'sdk_method',
      source: 'sdk',
      snippet: `Code from ${repo}`,
      confidence: 0.95,
      rank: 1,
    }],
    topConfidence: 0.95,
    coverage: ['sdk'],
    gaps: [],
    index_version: new Date().toISOString(),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Per-repo tests: okta-named repos (query mentions the repo → should pass)
// ═══════════════════════════════════════════════════════════════════════════

describe('SDK Family Match — per-repo coverage (okta-named)', () => {
  const oktaRepos = REPOS.filter(([_, isOkta]) => isOkta);

  for (const [repo] of oktaRepos) {
    test(`${repo}: query mentioning repo passes via node_id extraction`, () => {
      const input: ValidationInput = {
        query: `How do I use ${repo}?`,
        toolName: 'search',
        toolResult: makeSearchResult(repo),
      };
      const result = runStructuralChecks(input);
      const failures = result.failures.filter((f) => f.check === 'sdk-family-match');
      expect(failures).toHaveLength(0);
    });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Per-repo tests: non-okta-named repos (samples, customer-detections, etc.)
// These repos don't match okta-[\w-]+ so queries about them get sdk_not_specified caveat
// ═══════════════════════════════════════════════════════════════════════════

describe('SDK Family Match — per-repo coverage (non-okta-named)', () => {
  const nonOktaRepos = REPOS.filter(([_, isOkta]) => !isOkta);

  for (const [repo] of nonOktaRepos) {
    test(`${repo}: query without okta-* name gets sdk_not_specified caveat (not failure)`, () => {
      const input: ValidationInput = {
        query: `Show me examples from ${repo}`,
        toolName: 'search',
        toolResult: makeSearchResult(repo),
      };
      const result = runStructuralChecks(input);
      const failures = result.failures.filter((f) => f.check === 'sdk-family-match');
      expect(failures).toHaveLength(0);
      const caveat = result.caveats.find((c) => c.type === 'sdk_not_specified');
      expect(caveat).toBeDefined();
    });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Cross-SDK mismatch tests: query asks about SDK X but results are from SDK Y
// ═══════════════════════════════════════════════════════════════════════════

describe('SDK Family Match — cross-SDK mismatch via node_id', () => {
  const mismatchPairs: Array<[string, string]> = [
    ['okta-auth-js', 'okta-sdk-golang'],
    ['okta-sdk-java', 'okta-sdk-python'],
    ['okta-sdk-dotnet', 'okta-react'],
    ['okta-mobile-kotlin', 'okta-mobile-swift'],
    ['terraform-provider-okta', 'okta-sdk-nodejs'],
    ['okta-angular', 'okta-vue'],
    ['okta-spring-boot', 'okta-aspnet'],
    ['okta-jwt-verifier-java', 'okta-jwt-verifier-golang'],
    ['okta-signin-widget', 'okta-sdk-java'],
    ['okta-react-native', 'okta-auth-js'],
  ];

  for (const [queried, returned] of mismatchPairs) {
    test(`query ${queried} but results from ${returned} → FAIL`, () => {
      const input: ValidationInput = {
        query: `How do I use ${queried}?`,
        toolName: 'search',
        toolResult: makeSearchResult(returned),
      };
      const result = runStructuralChecks(input);
      const failures = result.failures.filter((f) => f.check === 'sdk-family-match');
      expect(failures.length).toBeGreaterThan(0);
      expect(failures[0].severity).toBe('critical');
    });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Edge cases
// ═══════════════════════════════════════════════════════════════════════════

describe('SDK Family Match — edge cases', () => {
  test('empty results with SDK query → fails (caught by non-empty-results too)', () => {
    const input: ValidationInput = {
      query: 'okta-sdk-golang list users',
      toolName: 'search',
      toolResult: {
        verdict: 'CONFIRMED',
        results: [],
        topConfidence: 0.95,
        coverage: [],
        gaps: [],
        index_version: new Date().toISOString(),
      },
    };
    const result = runStructuralChecks(input);
    const failures = result.failures.filter((f) => f.check === 'sdk-family-match');
    expect(failures.length).toBeGreaterThan(0);
  });

  test('node_id without colon prefix is not extracted', () => {
    const input: ValidationInput = {
      query: 'okta-sdk-java usage',
      toolName: 'search',
      toolResult: {
        verdict: 'CONFIRMED',
        results: [{ node_id: 'no-prefix-here', name: 'test', type: 'sdk_method', source: 'sdk', snippet: 'test', confidence: 0.95, rank: 1 }],
        topConfidence: 0.95,
        coverage: ['sdk'],
        gaps: [],
        index_version: new Date().toISOString(),
      },
    };
    const result = runStructuralChecks(input);
    const failures = result.failures.filter((f) => f.check === 'sdk-family-match');
    expect(failures.length).toBeGreaterThan(0);
  });

  test('mixed results: some have sdk field, some use node_id', () => {
    const input: ValidationInput = {
      query: 'okta-sdk-java and okta-sdk-python comparison',
      toolName: 'search',
      toolResult: {
        verdict: 'CONFIRMED',
        results: [
          { sdk: 'okta-sdk-java', name: 'UserApi', type: 'sdk_method', source: 'sdk', snippet: 'Java', confidence: 0.95, rank: 1 },
          { node_id: 'file:okta-sdk-python/okta/client.py', name: 'Client', type: 'sdk_method', source: 'sdk', snippet: 'Python', confidence: 0.9, rank: 2 },
        ],
        topConfidence: 0.95,
        coverage: ['sdk'],
        gaps: [],
        index_version: new Date().toISOString(),
      },
    };
    const result = runStructuralChecks(input);
    expect(result.failures.filter((f) => f.check === 'sdk-family-match')).toHaveLength(0);
    // Both SDKs found → no multi_sdk_incomplete caveat
    expect(result.caveats.filter((c) => c.type === 'multi_sdk_incomplete')).toHaveLength(0);
  });

  test('multiple results from same repo deduplicate correctly', () => {
    const input: ValidationInput = {
      query: 'okta-auth-js tokenManager',
      toolName: 'search',
      toolResult: {
        verdict: 'CONFIRMED',
        results: [
          { node_id: 'file:okta-auth-js/src/TokenManager.ts', name: 'TokenManager', type: 'sdk_method', source: 'sdk', snippet: 'token', confidence: 0.95, rank: 1 },
          { node_id: 'file:okta-auth-js/src/OktaAuth.ts', name: 'OktaAuth', type: 'sdk_method', source: 'sdk', snippet: 'auth', confidence: 0.9, rank: 2 },
          { node_id: 'file:okta-auth-js/src/types.ts', name: 'types', type: 'sdk_method', source: 'sdk', snippet: 'types', confidence: 0.85, rank: 3 },
        ],
        topConfidence: 0.95,
        coverage: ['sdk'],
        gaps: [],
        index_version: new Date().toISOString(),
      },
    };
    const result = runStructuralChecks(input);
    expect(result.failures.filter((f) => f.check === 'sdk-family-match')).toHaveLength(0);
  });

  test('terraform-provider-oktapam is recognized via query + node_id', () => {
    const input: ValidationInput = {
      query: 'terraform-provider-oktapam setup',
      toolName: 'search',
      toolResult: {
        verdict: 'CONFIRMED',
        results: [{ node_id: 'file:terraform-provider-oktapam/okta/resource.go', name: 'resource', type: 'tf_resource', source: 'terraform', snippet: 'pam', confidence: 0.9, rank: 1 }],
        topConfidence: 0.9,
        coverage: ['terraform'],
        gaps: [],
        index_version: new Date().toISOString(),
      },
    };
    const result = runStructuralChecks(input);
    // terraform-provider-oktapam matches both query extraction and node_id extraction
    expect(result.failures.filter((f) => f.check === 'sdk-family-match')).toHaveLength(0);
  });
});
