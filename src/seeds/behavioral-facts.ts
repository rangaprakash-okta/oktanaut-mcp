import type { DB } from '../db';

export function seedBehavioralFacts(db: DB): void {
  const now = new Date().toISOString();

  // Stub nodes that may not exist in the main database
  const stubNodes = [
    {
      id: 'widget:sign-in-widget',
      name: 'Okta Sign-In Widget',
      type: 'auth_pattern' as const,
    },
    {
      id: 'ui:user-dashboard',
      name: 'Okta User Dashboard',
      type: 'auth_pattern' as const,
    },
    {
      id: 'sdk:okta-idx',
      name: 'Okta IDX SDK',
      type: 'sdk_method' as const,
    },
    {
      id: 'el:federated-claims',
      name: 'Federated Claims Expression Context',
      type: 'auth_pattern' as const,
      canonical_file: 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/guides/federated-claims/main/index.md',
    },
    {
      id: 'el:ie-expression-language',
      name: 'Identity Engine Expression Language',
      type: 'help_doc' as const,
      canonical_file: 'file:okta-developer-docs/packages/@okta/vuepress-site/docs/reference/okta-expression-language-in-identity-engine/index.md',
    },
  ];

  // Upsert stub nodes and insert FTS chunks so they're discoverable via search
  for (const node of stubNodes) {
    const canonical = 'canonical_file' in node ? (node as { canonical_file: string }).canonical_file : undefined;
    db.upsertNode({
      id: node.id,
      type: node.type,
      name: node.name,
      source: 'seed',
      indexed_at: now,
      metadata: canonical ? { canonical_file: canonical } : undefined,
    });
    db.clearChunksForNode(node.id);
    db.insertChunk(node.id, node.name);
  }

  // Behavioral facts as edges
  const behavioralFacts = [
    {
      from_id: 'auth:custom-authenticator',
      to_id: 'widget:sign-in-widget',
      relationship: 'INCOMPATIBLE_WITH' as const,
      confidence: 0.95,
      source: 'seed' as const,
      statement:
        'Custom Authenticators using the Okta Devices SDK cannot be enrolled via the Okta Sign-In Widget. A native app integration is required.',
      last_verified: '2024-01-01',
    },
    {
      from_id: 'auth:custom-authenticator',
      to_id: 'ui:user-dashboard',
      relationship: 'INCOMPATIBLE_WITH' as const,
      confidence: 0.95,
      source: 'seed' as const,
      statement:
        'Custom Authenticators using the Okta Devices SDK are not supported in the Okta User Dashboard for self-enrollment.',
      last_verified: '2024-01-01',
    },
    {
      from_id: 'sdk:okta-idx',
      to_id: 'platform:oie',
      relationship: 'ONLY_WORKS_IN' as const,
      confidence: 1.0,
      source: 'seed' as const,
      statement:
        'The IDX SDK only works with OIE (Identity Engine) orgs. Classic Engine orgs are not supported.',
      last_verified: '2024-01-01',
    },
    {
      from_id: 'sdk:okta-idx',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH' as const,
      confidence: 1.0,
      source: 'seed' as const,
      statement: 'The IDX SDK does NOT work with Classic Engine orgs — INCOMPATIBLE.',
      last_verified: '2024-01-01',
    },
    // RC-1: Feature scope is defined by the reference doc, not by a guide's example coverage.
    // Federated claims use the full IE Expression Language — guides showing only entitlement
    // examples don't narrow the supported expression set.
    {
      from_id: 'el:federated-claims',
      to_id: 'el:ie-expression-language',
      relationship: 'REQUIRES' as const,
      confidence: 0.95,
      source: 'seed' as const,
      statement:
        'Federated claims evaluate the full Identity Engine Expression Language. A guide that demonstrates only one use case (e.g., entitlements) does not define the feature boundary — the EL reference doc does.',
      last_verified: '2026-03-28',
    },
  ];

  // Upsert each behavioral fact edge + index statement for FTS discovery
  for (const fact of behavioralFacts) {
    db.upsertEdge({
      from_id: fact.from_id,
      to_id: fact.to_id,
      relationship: fact.relationship,
      confidence: fact.confidence,
      source: fact.source,
      metadata: {
        statement: fact.statement,
        last_verified: fact.last_verified,
      },
      detected_at: now,
    });
    // Insert edge statement as FTS chunk on the from_id node so search can find it
    db.insertChunk(fact.from_id, fact.statement);
  }
}
