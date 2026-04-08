import type { DB } from '../db';

export function seedDeprecatedRepos(db: DB): void {
  const now = new Date().toISOString();

  const deprecatedRepos = [
    {
      id: 'repo:samples-aspnet',
      name: 'samples-aspnet',
      deprecated: true,
      replacedBy: null,
      archived_at: '2023-01-01',
      statement:
        'samples-aspnet is archived and no longer maintained. No official replacement exists — check okta-aspnet-mvc-example or samples-dotnet for alternatives.',
    },
    {
      id: 'repo:samples-xamarin',
      name: 'samples-xamarin',
      deprecated: true,
      replacedBy: 'repo:samples-maui',
      archived_at: '2023-06-01',
      statement: 'samples-xamarin is deprecated. Use samples-maui (.NET MAUI) as the modern cross-platform replacement.',
    },
    {
      id: 'repo:okta-sdk-php',
      name: 'okta-sdk-php',
      deprecated: true,
      replacedBy: null,
      archived_at: '2024-01-01',
      statement:
        'The official Okta PHP SDK is no longer maintained. The Okta APIs can be accessed directly via HTTP, or community-maintained libraries may be used.',
    },
    {
      id: 'repo:okta-oidc-ios',
      name: 'okta-oidc-ios',
      deprecated: true,
      replacedBy: 'repo:okta-mobile-swift',
      archived_at: '2022-12-01',
      statement:
        'okta-oidc-ios is deprecated. Use okta-mobile-swift (OktaOAuth2 framework) for iOS/macOS development.',
    },
    {
      id: 'repo:okta-idx-swift',
      name: 'okta-idx-swift',
      deprecated: true,
      replacedBy: 'repo:okta-mobile-swift',
      archived_at: '2026-02-05',
      statement:
        'okta-idx-swift (InteractionCodeFlow) was archived on 2026-02-05. The OktaIdx library was merged into okta-mobile-swift and renamed OktaIdxAuth. Migrate to okta-mobile-swift — the InteractionCodeFlow class in okta-idx-swift has a confirmed bug where additionalParameters passed to the initializer are stored but never forwarded to any API request.',
    },
    {
      id: 'repo:okta-idx-android',
      name: 'okta-idx-android',
      deprecated: true,
      replacedBy: 'repo:okta-mobile-kotlin',
      archived_at: '2025-01-01',
      statement:
        'okta-idx-android is deprecated. Use okta-mobile-kotlin for Android IDX authentication flows.',
    },
  ];

  // Upsert each deprecated repo and create edges
  for (const repo of deprecatedRepos) {
    // Upsert the deprecated repo node
    db.upsertNode({
      id: repo.id,
      type: 'sample_file',
      name: repo.name,
      source: 'seed',
      indexed_at: now,
      metadata: {
        deprecated: repo.deprecated,
        archived_at: repo.archived_at,
        replacedBy: repo.replacedBy,
      },
    });
    // Insert FTS chunk so text search can discover this deprecated repo
    db.clearChunksForNode(repo.id);
    db.insertChunk(repo.id, `${repo.name} deprecated ${repo.statement}`);

    // If there's a replacement, create REPLACED_BY edge
    if (repo.replacedBy) {
      // Upsert the replacement node as a stub if needed
      db.upsertNode({
        id: repo.replacedBy,
        type: 'sample_file',
        name: repo.replacedBy.replace('repo:', ''),
        source: 'seed',
        indexed_at: now,
      });

      // Create REPLACED_BY edge
      db.upsertEdge({
        from_id: repo.id,
        to_id: repo.replacedBy,
        relationship: 'REPLACED_BY',
        confidence: 1.0,
        source: 'seed',
        metadata: {
          statement: repo.statement,
        },
        detected_at: now,
      });
    } else {
      // If no replacement, mark with UNDOCUMENTED edge (self-reference)
      db.upsertEdge({
        from_id: repo.id,
        to_id: repo.id,
        relationship: 'UNDOCUMENTED',
        confidence: 1.0,
        source: 'seed',
        metadata: {
          statement: repo.statement,
        },
        detected_at: now,
      });
    }
  }
}
