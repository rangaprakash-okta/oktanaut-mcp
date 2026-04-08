import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { DB } from '../src/db';
import { seedAuthTypes } from '../src/seeds/auth-types';
import { seedBehavioralFacts } from '../src/seeds/behavioral-facts';
import { seedDeprecatedRepos } from '../src/seeds/deprecated-repos';

describe('Seeds', () => {
  let db: DB;

  beforeEach(() => { db = new DB(':memory:'); db.migrate(); });
  afterEach(() => { db.close(); });

  // ========================================================================
  // auth-types.ts
  // ========================================================================
  describe('seedAuthTypes', () => {
    test('creates platform:oie node', () => {
      seedAuthTypes(db);
      const node = db.getNode('platform:oie');
      expect(node).not.toBeNull();
      expect(node!.type).toBe('auth_type');
      expect(node!.name).toBe('Okta Identity Engine (OIE)');
      expect(node!.source).toBe('seed');
    });

    test('creates platform:classic node', () => {
      seedAuthTypes(db);
      const node = db.getNode('platform:classic');
      expect(node).not.toBeNull();
      expect(node!.type).toBe('auth_type');
      expect(node!.name).toBe('Okta Classic Engine');
      expect(node!.source).toBe('seed');
    });

    test('creates 12 auth_type nodes', () => {
      seedAuthTypes(db);
      const authNodes = db.queryAll<{ id: string }>(
        `SELECT id FROM nodes WHERE id LIKE 'auth:%'`
      );
      expect(authNodes.length).toBe(12);
    });

    test('creates ONLY_WORKS_IN edges for each auth type', () => {
      seedAuthTypes(db);
      // okta-password works in both platforms (2 edges)
      const passwordEdges = db.getEdgesFrom('auth:okta-password', 'ONLY_WORKS_IN');
      expect(passwordEdges.length).toBe(2);
      expect(passwordEdges.map(e => e.to_id).sort()).toEqual(['platform:classic', 'platform:oie']);

      // okta-verify-push works only in OIE (1 edge)
      const pushEdges = db.getEdgesFrom('auth:okta-verify-push', 'ONLY_WORKS_IN');
      expect(pushEdges.length).toBe(1);
      expect(pushEdges[0].to_id).toBe('platform:oie');

      // on-prem-mfa works only in Classic (1 edge)
      const onPremEdges = db.getEdgesFrom('auth:on-prem-mfa', 'ONLY_WORKS_IN');
      expect(onPremEdges.length).toBe(1);
      expect(onPremEdges[0].to_id).toBe('platform:classic');
    });

    test('edges have correct confidence values', () => {
      seedAuthTypes(db);
      // on-prem-mfa has confidence 0.9
      const onPremEdges = db.getEdgesFrom('auth:on-prem-mfa', 'ONLY_WORKS_IN');
      expect(onPremEdges[0].confidence).toBe(0.9);

      // custom-authenticator has confidence 0.95
      const customEdges = db.getEdgesFrom('auth:custom-authenticator', 'ONLY_WORKS_IN');
      expect(customEdges[0].confidence).toBe(0.95);

      // okta-password has confidence 1.0
      const passwordEdges = db.getEdgesFrom('auth:okta-password', 'ONLY_WORKS_IN');
      expect(passwordEdges[0].confidence).toBe(1.0);
    });

    test('creates FTS chunks for platform nodes', () => {
      seedAuthTypes(db);
      const oieResults = db.searchFTS('Identity Engine OIE', 5);
      expect(oieResults.some(r => r.node_id === 'platform:oie')).toBe(true);

      const classicResults = db.searchFTS('Classic Engine', 5);
      expect(classicResults.some(r => r.node_id === 'platform:classic')).toBe(true);
    });

    test('creates FTS chunks for auth_type nodes', () => {
      seedAuthTypes(db);
      const results = db.searchFTS('WebAuthn FIDO2', 5);
      expect(results.some(r => r.node_id === 'auth:webauthn')).toBe(true);
    });

    test('is idempotent (run twice → same node count)', () => {
      seedAuthTypes(db);
      const count1 = db.queryAll<{ count: number }>('SELECT COUNT(*) as count FROM nodes')[0]!.count;

      seedAuthTypes(db);
      const count2 = db.queryAll<{ count: number }>('SELECT COUNT(*) as count FROM nodes')[0]!.count;

      expect(count2).toBe(count1);
    });

    test('edges have statement metadata', () => {
      seedAuthTypes(db);
      const edges = db.getEdgesFrom('auth:okta-verify-push', 'ONLY_WORKS_IN');
      expect(edges[0].metadata?.statement).toContain('Okta Verify Push');
      expect(edges[0].metadata?.statement).toContain('OIE');
    });
  });

  // ========================================================================
  // behavioral-facts.ts
  // ========================================================================
  describe('seedBehavioralFacts', () => {
    // seedBehavioralFacts references platform:oie, platform:classic, and auth:custom-authenticator
    // These are created by seedAuthTypes, so we seed auth types first
    function seedPrerequisites() {
      seedAuthTypes(db);
    }

    test('creates 3 stub nodes', () => {
      seedPrerequisites();
      seedBehavioralFacts(db);
      expect(db.getNode('widget:sign-in-widget')).not.toBeNull();
      expect(db.getNode('ui:user-dashboard')).not.toBeNull();
      expect(db.getNode('sdk:okta-idx')).not.toBeNull();
    });

    test('stub nodes have correct types', () => {
      seedPrerequisites();
      seedBehavioralFacts(db);
      expect(db.getNode('widget:sign-in-widget')!.type).toBe('auth_pattern');
      expect(db.getNode('ui:user-dashboard')!.type).toBe('auth_pattern');
      expect(db.getNode('sdk:okta-idx')!.type).toBe('sdk_method');
    });

    test('creates 4 behavioral fact edges', () => {
      seedPrerequisites();
      seedBehavioralFacts(db);

      // INCOMPATIBLE_WITH edges: custom-authenticator → widget, custom-authenticator → dashboard
      const customWidgetEdges = db.getEdgesFrom('auth:custom-authenticator', 'INCOMPATIBLE_WITH');
      expect(customWidgetEdges.length).toBe(2);

      // ONLY_WORKS_IN edge: okta-idx → platform:oie
      const idxOieEdges = db.getEdgesFrom('sdk:okta-idx', 'ONLY_WORKS_IN');
      expect(idxOieEdges.length).toBe(1);
      expect(idxOieEdges[0].to_id).toBe('platform:oie');

      // INCOMPATIBLE_WITH edge: okta-idx → platform:classic
      const idxClassicEdges = db.getEdgesFrom('sdk:okta-idx', 'INCOMPATIBLE_WITH');
      expect(idxClassicEdges.length).toBe(1);
      expect(idxClassicEdges[0].to_id).toBe('platform:classic');
    });

    test('edges have statement metadata', () => {
      seedPrerequisites();
      seedBehavioralFacts(db);
      const edges = db.getEdgesFrom('sdk:okta-idx', 'INCOMPATIBLE_WITH');
      expect(edges[0].metadata?.statement).toContain('IDX SDK');
      expect(edges[0].metadata?.statement).toContain('Classic Engine');
    });

    test('edges have last_verified metadata', () => {
      seedPrerequisites();
      seedBehavioralFacts(db);
      const edges = db.getEdgesFrom('sdk:okta-idx', 'ONLY_WORKS_IN');
      expect(edges[0].metadata?.last_verified).toBe('2024-01-01');
    });

    test('requires auth:custom-authenticator from seedAuthTypes for full edge coverage', () => {
      seedPrerequisites();
      seedBehavioralFacts(db);
      const edges = db.getEdgesFrom('auth:custom-authenticator', 'INCOMPATIBLE_WITH');
      expect(edges.length).toBe(2);
    });
  });

  // ========================================================================
  // deprecated-repos.ts
  // ========================================================================
  describe('seedDeprecatedRepos', () => {
    test('creates 6 deprecated repo nodes', () => {
      seedDeprecatedRepos(db);
      const deprecatedNodes = [
        'repo:samples-aspnet',
        'repo:samples-xamarin',
        'repo:okta-sdk-php',
        'repo:okta-oidc-ios',
        'repo:okta-idx-swift',
        'repo:okta-idx-android',
      ];
      for (const id of deprecatedNodes) {
        const node = db.getNode(id);
        expect(node).not.toBeNull();
        expect(node!.metadata?.deprecated).toBe(true);
      }
    });

    test('deprecated nodes have archived_at metadata', () => {
      seedDeprecatedRepos(db);
      const node = db.getNode('repo:samples-xamarin');
      expect(node!.metadata?.archived_at).toBe('2023-06-01');
    });

    test('creates REPLACED_BY edges for repos with replacements (4 repos)', () => {
      seedDeprecatedRepos(db);
      // samples-xamarin → samples-maui
      const xamarinEdges = db.getEdgesFrom('repo:samples-xamarin', 'REPLACED_BY');
      expect(xamarinEdges.length).toBe(1);
      expect(xamarinEdges[0].to_id).toBe('repo:samples-maui');

      // okta-oidc-ios → okta-mobile-swift
      const iosEdges = db.getEdgesFrom('repo:okta-oidc-ios', 'REPLACED_BY');
      expect(iosEdges.length).toBe(1);
      expect(iosEdges[0].to_id).toBe('repo:okta-mobile-swift');

      // okta-idx-swift → okta-mobile-swift
      const swiftEdges = db.getEdgesFrom('repo:okta-idx-swift', 'REPLACED_BY');
      expect(swiftEdges.length).toBe(1);
      expect(swiftEdges[0].to_id).toBe('repo:okta-mobile-swift');

      // okta-idx-android → okta-mobile-kotlin
      const androidEdges = db.getEdgesFrom('repo:okta-idx-android', 'REPLACED_BY');
      expect(androidEdges.length).toBe(1);
      expect(androidEdges[0].to_id).toBe('repo:okta-mobile-kotlin');
    });

    test('creates UNDOCUMENTED self-edges for repos without replacements (2 repos)', () => {
      seedDeprecatedRepos(db);
      // samples-aspnet → samples-aspnet (self-reference)
      const aspnetEdges = db.getEdgesFrom('repo:samples-aspnet', 'UNDOCUMENTED');
      expect(aspnetEdges.length).toBe(1);
      expect(aspnetEdges[0].to_id).toBe('repo:samples-aspnet');

      // okta-sdk-php → okta-sdk-php (self-reference)
      const phpEdges = db.getEdgesFrom('repo:okta-sdk-php', 'UNDOCUMENTED');
      expect(phpEdges.length).toBe(1);
      expect(phpEdges[0].to_id).toBe('repo:okta-sdk-php');
    });

    test('creates replacement stub nodes', () => {
      seedDeprecatedRepos(db);
      expect(db.getNode('repo:samples-maui')).not.toBeNull();
      expect(db.getNode('repo:okta-mobile-swift')).not.toBeNull();
      expect(db.getNode('repo:okta-mobile-kotlin')).not.toBeNull();
    });

    test('replacement stub nodes have correct name (strip repo: prefix)', () => {
      seedDeprecatedRepos(db);
      expect(db.getNode('repo:samples-maui')!.name).toBe('samples-maui');
      expect(db.getNode('repo:okta-mobile-swift')!.name).toBe('okta-mobile-swift');
    });

    test('REPLACED_BY edges have statement metadata', () => {
      seedDeprecatedRepos(db);
      const edges = db.getEdgesFrom('repo:samples-xamarin', 'REPLACED_BY');
      expect(edges[0].metadata?.statement).toContain('samples-xamarin');
      expect(edges[0].metadata?.statement).toContain('samples-maui');
    });

    test('UNDOCUMENTED edges have statement metadata', () => {
      seedDeprecatedRepos(db);
      const edges = db.getEdgesFrom('repo:samples-aspnet', 'UNDOCUMENTED');
      expect(edges[0].metadata?.statement).toContain('samples-aspnet');
      expect(edges[0].metadata?.statement).toContain('archived');
    });

    test('all deprecated nodes have type sample_file', () => {
      seedDeprecatedRepos(db);
      const nodes = db.queryAll<{ type: string }>(`SELECT type FROM nodes WHERE id LIKE 'repo:%' AND source = 'seed'`);
      for (const node of nodes) {
        expect(node.type).toBe('sample_file');
      }
    });

    test('deprecated repos are FTS-searchable by name after seeding', () => {
      seedDeprecatedRepos(db);
      // search by FTS uses chunks_fts; deprecated repos must have chunks
      const results = db.searchFTS('okta-idx-swift', 5);
      expect(results.some(r => r.node_id.includes('okta-idx-swift'))).toBe(true);
    });

    test('FTS chunks do not duplicate on re-run', () => {
      seedDeprecatedRepos(db);
      const before = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'repo:okta-idx-swift'`)[0]?.c ?? 0;
      seedDeprecatedRepos(db);
      const after = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'repo:okta-idx-swift'`)[0]?.c ?? 0;
      expect(before).toBeGreaterThan(0);
      expect(after).toBe(before);
    });
  });

  describe('seed chunk idempotency (bug regression)', () => {
    test('seedAuthTypes does not double platform:oie chunks on re-run', () => {
      seedAuthTypes(db);
      const before = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'platform:oie'`)[0]?.c ?? 0;
      seedAuthTypes(db);
      const after = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'platform:oie'`)[0]?.c ?? 0;
      expect(before).toBe(after);
    });

    test('seedBehavioralFacts does not double el:federated-claims chunks on re-run', () => {
      seedAuthTypes(db); // auth-types must run first (seedBehavioralFacts depends on auth: nodes)
      seedBehavioralFacts(db);
      const before = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'el:federated-claims'`)[0]?.c ?? 0;
      seedAuthTypes(db);
      seedBehavioralFacts(db);
      const after = db.queryAll<{ c: number }>(`SELECT COUNT(*) as c FROM chunks_fts WHERE node_id = 'el:federated-claims'`)[0]?.c ?? 0;
      expect(before).toBe(after);
    });
  });
});
