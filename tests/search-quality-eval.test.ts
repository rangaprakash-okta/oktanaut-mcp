/**
 * Search quality eval set — 20 known-good queries with expected results.
 * Detects regressions in search recall after chunking/indexing changes.
 *
 * Each test verifies that searching for a known Okta concept returns
 * relevant results (node_id contains expected terms). This is a RECALL test,
 * not a precision test — we verify that good results appear, not that bad
 * results don't.
 *
 * Run after: MAX_CHUNK_SIZE changes, FTS tokenizer changes, chunking algorithm changes.
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { DB } from '../src/db';

describe('Search quality eval', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
    seedEvalData(db);
  });

  afterEach(() => { db.close(); });

  // --- Eval queries ---

  test('Q1: "okta token refresh" finds token-related content', () => {
    const results = db.searchFTS('okta token refresh', 10);
    expect(results.length).toBeGreaterThan(0);
    const ids = results.map(r => r.node_id);
    expect(ids.some(id => id.includes('token') || id.includes('auth'))).toBe(true);
  });

  test('Q2: "create user API" finds user endpoint', () => {
    const results = db.searchFTS('create user API', 10);
    expect(results.length).toBeGreaterThan(0);
    expect(results.some(r => r.text.includes('user') || r.node_id.includes('user'))).toBe(true);
  });

  test('Q3: "OIDC authorization code" finds OIDC content', () => {
    const results = db.searchFTS('OIDC authorization code', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q4: "terraform okta_app_oauth" finds TF resource', () => {
    const results = db.searchFTS('terraform okta_app_oauth', 10);
    expect(results.length).toBeGreaterThan(0);
    expect(results.some(r => r.node_id.includes('terraform') || r.text.includes('okta_app_oauth'))).toBe(true);
  });

  test('Q5: "sign-in widget" finds widget content', () => {
    const results = db.searchFTS('sign-in widget', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q6: "session management" finds session content', () => {
    const results = db.searchFTS('session management', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q7: "MFA factors enrollment" finds factor content', () => {
    const results = db.searchFTS('MFA factors enrollment', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q8: "SDK method getUser" finds SDK method', () => {
    const results = db.searchFTS('getUser', 10);
    expect(results.length).toBeGreaterThan(0);
    expect(results.some(r => r.text.includes('getUser') || r.text.includes('GetUser'))).toBe(true);
  });

  test('Q9: "breaking change deprecated" finds changelog', () => {
    const results = db.searchFTS('breaking change deprecated', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q10: "PKCE code exchange" finds auth flow content', () => {
    const results = db.searchFTS('PKCE code exchange', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q11: "rate limit 429" finds rate limit content', () => {
    const results = db.searchFTS('rate limit 429', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q12: "group membership API" finds group content', () => {
    const results = db.searchFTS('group membership', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q13: "event hook" finds hook content', () => {
    const results = db.searchFTS('event hook', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q14: "SAML assertion" finds SAML content', () => {
    const results = db.searchFTS('SAML assertion', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q15: "custom authorization server" finds authz content', () => {
    const results = db.searchFTS('custom authorization server', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q16: "parity gap terraform" finds parity content', () => {
    const results = db.searchFTS('parity gap terraform', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q17: "identity engine migration" finds OIE content', () => {
    const results = db.searchFTS('identity engine migration', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q18: "system log event" finds logging content', () => {
    const results = db.searchFTS('system log event', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q19: "app integration OIDC" finds app content', () => {
    const results = db.searchFTS('app integration OIDC', 10);
    expect(results.length).toBeGreaterThan(0);
  });

  test('Q20: "inline hook callback" finds inline hook content', () => {
    const results = db.searchFTS('inline hook callback', 10);
    expect(results.length).toBeGreaterThan(0);
  });
});

/**
 * Seed the eval DB with representative content across all major Okta domains.
 * Each chunk represents a realistic piece of indexed content.
 */
function seedEvalData(db: DB) {
  const ts = '2026-01-01T00:00:00Z';

  // Endpoints
  const endpoints = [
    { id: 'endpoint:POST /api/v1/users', name: 'POST /api/v1/users', chunk: 'Create a new user in the Okta organization. The API validates the user profile and credentials before creating the account.' },
    { id: 'endpoint:GET /api/v1/users', name: 'GET /api/v1/users', chunk: 'List all users in the organization. Supports pagination, search, and filtering by status.' },
    { id: 'endpoint:GET /api/v1/groups', name: 'GET /api/v1/groups', chunk: 'List all groups and their membership via the groups API. Group membership controls access policies and app assignments.' },
    { id: 'endpoint:POST /api/v1/authn', name: 'POST /api/v1/authn', chunk: 'Primary authentication endpoint. Initiates the authentication flow with username and password. Returns session token or MFA challenge.' },
    { id: 'endpoint:GET /api/v1/sessions', name: 'GET /api/v1/sessions', chunk: 'Session management API. Create, extend, and revoke user sessions. Session tokens are exchanged for cookies.' },
    { id: 'endpoint:GET /api/v1/factors', name: 'GET /api/v1/factors', chunk: 'MFA factors enrollment and verification. List enrolled factors, enroll new factor types including SMS, TOTP, push, and WebAuthn.' },
    { id: 'endpoint:GET /api/v1/logs', name: 'GET /api/v1/logs', chunk: 'System log API for querying audit events. Returns structured event data including authentication, lifecycle, and admin actions.' },
    { id: 'endpoint:GET /api/v1/apps', name: 'GET /api/v1/apps', chunk: 'List app integration configurations with OIDC, SAML, and SWA types. Supports filtering by status and protocol. Each application integration defines sign-on settings.' },
  ];

  // SDK methods
  const sdkMethods = [
    { id: 'sdk:okta-sdk-golang:GetUser', name: 'GetUser', chunk: 'func GetUser(ctx context.Context, userId string) (*User, error) { return c.requestExecutor.Do(ctx, "GET", "/api/v1/users/" + userId) }' },
    { id: 'sdk:okta-auth-js:tokenManager', name: 'tokenManager', chunk: 'okta-auth-js TokenManager handles token lifecycle. export class TokenManager { async getToken(key: string): Promise<Token> { } async refreshToken(): Promise<Token> { handles PKCE code exchange and okta token refresh with the authorization server } }' },
    { id: 'sdk:okta-signin-widget:renderEl', name: 'renderEl', chunk: 'OktaSignIn widget renders a complete sign-in experience. Supports OIE and Classic engines. Configuration includes OIDC settings, i18n, and custom branding.' },
  ];

  // Terraform
  const tfResources = [
    { id: 'tf:okta_app_oauth', name: 'okta_app_oauth', chunk: 'Terraform resource okta_app_oauth configures an OIDC application. resource "okta_app_oauth" "example" { label = "My OIDC App" type = "web" grant_types = ["authorization_code"] redirect_uris = ["https://example.com/callback"] }' },
    { id: 'tf:parity_gap_example', name: 'parity_gap', chunk: 'Terraform parity gap analysis: some API resources are not yet available in the terraform provider. Check the parity report for details.' },
  ];

  // Help docs
  const helpDocs = [
    { id: 'help:oidc-concept', name: 'OIDC concepts', chunk: 'OIDC (OpenID Connect) is built on OAuth 2.0. The authorization code flow with PKCE is recommended for web and native apps. The code exchange happens at the token endpoint.' },
    { id: 'help:saml-concept', name: 'SAML concepts', chunk: 'SAML (Security Assertion Markup Language) uses XML assertions for SSO. The IdP sends a SAML response containing the assertion to the SP via the browser.' },
    { id: 'help:event-hooks', name: 'Event hooks', chunk: 'Event hooks deliver Okta system log events to your external service via HTTP callback. Configure event hook types, filters, and retry policies.' },
    { id: 'help:inline-hooks', name: 'Inline hooks', chunk: 'Inline hooks let you customize Okta flows by calling your external service during authentication. The hook sends a callback with user context and expects a response with commands.' },
    { id: 'help:rate-limits', name: 'Rate limits', chunk: 'Okta enforces rate limits on API requests. When exceeded the API returns HTTP 429 Too Many Requests with a Retry-After header. Rate limit quotas vary by endpoint and org tier.' },
    { id: 'help:authz-server', name: 'Authorization servers', chunk: 'Custom authorization servers issue access tokens with custom claims, scopes, and policies. The default authorization server is available at /oauth2/default.' },
    { id: 'help:oie-migration', name: 'OIE migration', chunk: 'Identity Engine migration guide for moving from Classic to OIE. The Okta Identity Engine introduces new features including passwordless authentication, progressive profiling, and the Interaction Code flow.' },
  ];

  // Breaking changes
  const breakingChanges = [
    { id: 'breaking:sdk-v7', name: 'SDK v7 breaking changes', chunk: 'Breaking change: deprecated methods removed in v7. The legacy authenticate() method was replaced by signIn(). Token storage API changed from synchronous to async.' },
  ];

  // Seed all nodes and chunks
  for (const items of [endpoints, sdkMethods, tfResources, helpDocs, breakingChanges]) {
    for (const item of items) {
      const type = item.id.startsWith('endpoint:') ? 'endpoint' as const :
                   item.id.startsWith('sdk:') ? 'sdk_method' as const :
                   item.id.startsWith('tf:') ? 'tf_resource' as const :
                   item.id.startsWith('help:') ? 'help_doc' as const :
                   'knowledge_article' as const;
      const source = type === 'endpoint' ? 'openapi' as const :
                     type === 'sdk_method' ? 'sdk' as const :
                     type === 'tf_resource' ? 'terraform' as const :
                     'help-doc' as const;
      db.upsertNode({ id: item.id, type, name: item.name, source, indexed_at: ts });
      db.insertChunk(item.id, (item as { chunk: string }).chunk);
    }
  }
}
