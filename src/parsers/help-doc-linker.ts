import type { DB } from '../db';
import { log } from '../log';
import { HELP_DOC_LINKER_MAX_DOCS_PER_ENDPOINT } from '../config';

// Map help doc topic keywords to API path prefixes
const TOPIC_TO_ENDPOINTS: Record<string, string[]> = {
  'application': ['/api/v1/apps'],
  'user': ['/api/v1/users'],
  'group': ['/api/v1/groups'],
  'policy': ['/api/v1/policies'],
  'authenticator': ['/api/v1/authenticators'],
  'factor': ['/api/v1/users/{userId}/factors', '/api/v1/org/factors'],
  'identity-provider': ['/api/v1/idps'],
  'authorization-server': ['/api/v1/authorizationServers'],
  'network-zone': ['/api/v1/zones'],
  'event-hook': ['/api/v1/eventHooks'],
  'inline-hook': ['/api/v1/inlineHooks'],
  'domain': ['/api/v1/domains'],
  'brand': ['/api/v1/brands'],
  'session': ['/api/v1/sessions'],
  'template': ['/api/v1/templates'],
  'feature': ['/api/v1/features'],
  'role': ['/api/v1/iam/roles'],
  'log': ['/api/v1/logs'],
  'system-log': ['/api/v1/logs'],
  'schema': ['/api/v1/meta/schemas'],
  'federated-claim': ['/api/v1/apps'],
  'oauth-claim': ['/api/v1/authorizationServers'],
  'token': ['/api/v1/authorizationServers'],
  'claim': ['/api/v1/authorizationServers', '/api/v1/apps'],
  'sign-on': ['/api/v1/apps'],
};

// Regex to extract /docs/... paths from markdown content
const DOC_LINK_PATTERN = /\/docs\/([\w\-\/]+)/g;

// Regex to extract StackSnippet names from VuePress guide files
// Matches: <StackSnippet snippet="snippetName" /> and <StackSnippet snippet="snippetName" inline />
const STACK_SNIPPET_PATTERN = /<StackSnippet\s+snippet="([^"]+)"/g;

export interface HelpDocLinkerResult {
  edgesAdded: number;
  crossRefEdgesAdded: number;
  snippetEdgesAdded: number;
}

/**
 * Extract the doc slug from a help_doc node ID.
 * Input:  file:okta-developer-docs/packages/@okta/vuepress-site/docs/reference/okta-expression-language-in-identity-engine/index.md
 * Output: reference/okta-expression-language-in-identity-engine
 */
function extractDocSlug(nodeId: string): string | null {
  // Match everything after /docs/ and before /index.md or .md
  const match = nodeId.match(/\/docs\/([\w\-\/]+?)(?:\/index)?\.md$/);
  return match ? match[1] : null;
}

/**
 * Build a map from doc slug → node ID for all help_doc nodes.
 * Supports multiple slug variants per node for flexible matching.
 */
function buildSlugMap(helpDocs: Array<{ id: string; name: string }>): Map<string, string> {
  const slugMap = new Map<string, string>();
  for (const doc of helpDocs) {
    const slug = extractDocSlug(doc.id);
    if (slug) {
      slugMap.set(slug, doc.id);
      // Also index without trailing slash segments for partial matches
      const parts = slug.split('/');
      if (parts.length >= 2) {
        // Index the last two segments as a short slug (e.g., "reference/okta-expression-language-in-identity-engine")
        slugMap.set(parts.slice(-2).join('/'), doc.id);
      }
    }
  }
  return slugMap;
}

/**
 * Extract cross-referenced doc paths from chunk text.
 * Returns unique slugs found in /docs/... links.
 */
function extractCrossRefSlugs(chunks: Array<{ text: string }>): Set<string> {
  const slugs = new Set<string>();
  for (const chunk of chunks) {
    let match: RegExpExecArray | null;
    // Reset lastIndex for global regex
    DOC_LINK_PATTERN.lastIndex = 0;
    while ((match = DOC_LINK_PATTERN.exec(chunk.text)) !== null) {
      // Clean trailing slashes and normalize
      const slug = match[1].replace(/\/+$/, '');
      if (slug.length > 0) {
        slugs.add(slug);
      }
    }
  }
  return slugs;
}

export function linkHelpDocs(db: DB): HelpDocLinkerResult {
  let edgesAdded = 0;
  let crossRefEdgesAdded = 0;
  let snippetEdgesAdded = 0;

  // help_doc nodes have IDs like "file:okta-developer-docs/path/to/file.md"
  const helpDocs = db.queryNodesByType('help_doc');
  const chunksByDocId = db.getChunksForNodesBatch(helpDocs.map(doc => doc.id));

  // Pre-build endpoint lookup: API path → endpoint node IDs
  const endpoints = db.queryNodesByType('endpoint');
  const endpointByPath = new Map<string, string[]>();
  for (const ep of endpoints) {
    // Endpoint names look like "GET /api/v1/apps" — extract path
    const pathMatch = ep.name.match(/^[A-Z]+\s+(\/api\/v1\/[^\s]+)/);
    if (pathMatch) {
      const path = pathMatch[1];
      const existing = endpointByPath.get(path) ?? [];
      existing.push(ep.id);
      endpointByPath.set(path, existing);
    }
  }

  // Pre-build topic → endpoint IDs map (avoids O(n³) inner loop)
  const topicToEndpointIds = new Map<string, string[]>();
  for (const [topic, paths] of Object.entries(TOPIC_TO_ENDPOINTS)) {
    const epIds = new Set<string>();
    for (const path of paths) {
      for (const [epPath, ids] of endpointByPath) {
        if (epPath.startsWith(path) || path.startsWith(epPath)) {
          for (const id of ids) epIds.add(id);
        }
      }
    }
    if (epIds.size > 0) topicToEndpointIds.set(topic, [...epIds]);
  }

  const slugMap = buildSlugMap(helpDocs);
  const now = new Date().toISOString();

  // Phase 3: StackSnippet inclusion edges
  // VuePress guide files use <StackSnippet snippet="name" /> to inline content from
  // platform-specific snippet files at .../main/{platform}/{name}.md.
  // Without these edges, traverse() from a guide index returns 0 edges to its step files.
  //
  // Build a scoped lookup: "guideName/snippetName" → nodeId[]
  // Snippet files match: .../guides/{guide}/main/{platform}/{name}.md (not index.md)
  const snippetByKey = new Map<string, string[]>();
  for (const doc of helpDocs) {
    const m = doc.id.match(/\/guides\/([\w-]+)\/main\/[\w-]+\/([\w-]+)\.md$/);
    if (m) {
      const key = `${m[1]}/${m[2]}`;
      const arr = snippetByKey.get(key) ?? [];
      arr.push(doc.id);
      snippetByKey.set(key, arr);
    }
  }

  // Track per-endpoint DOCUMENTED_BY count to cap fan-out
  const edgesPerEndpoint = new Map<string, number>();

  db.transaction(() => {
    // Retract all linker-owned edges before re-deriving — prevents stale edges from renamed docs
    db.execute(`DELETE FROM edges WHERE source = 'help-doc-linker'`);

    for (const doc of helpDocs) {
      const searchText = `${doc.id} ${doc.name}`.toLowerCase();
      const matchedEndpointTopics = new Map<string, string>();

      // Phase 1: Topic-keyword → endpoint edges (capped per endpoint)
      for (const [topic, epIds] of topicToEndpointIds) {
        if (!searchText.includes(topic)) continue;
        for (const epId of epIds) {
          if (!matchedEndpointTopics.has(epId)) {
            matchedEndpointTopics.set(epId, topic);
          }
        }
      }
      for (const [epId, topic] of matchedEndpointTopics) {
        const currentCount = edgesPerEndpoint.get(epId) ?? 0;
        if (currentCount >= HELP_DOC_LINKER_MAX_DOCS_PER_ENDPOINT) continue;
        db.upsertEdge({
          from_id: epId,
          to_id: doc.id,
          relationship: 'DOCUMENTED_BY',
          confidence: 0.65,
          source: 'help-doc-linker',
          metadata: { topic },
          detected_at: now,
        });
        edgesPerEndpoint.set(epId, currentCount + 1);
        edgesAdded++;
      }

      const chunks = chunksByDocId.get(doc.id) ?? [];
      if (chunks.length === 0) continue;

      // Phase 2: Cross-reference detection — doc-to-doc EXPLAINED_BY edges
      const refSlugs = extractCrossRefSlugs(chunks);
      for (const slug of refSlugs) {
        const targetId = slugMap.get(slug);
        if (!targetId || targetId === doc.id) continue;

        db.upsertEdge({
          from_id: doc.id,
          to_id: targetId,
          relationship: 'EXPLAINED_BY',
          confidence: 0.75,
          source: 'help-doc-linker',
          metadata: { cross_reference: `/docs/${slug}` },
          detected_at: now,
        });
        crossRefEdgesAdded++;
      }

      // Phase 3: StackSnippet inclusion edges
      const guideMatch = doc.id.match(/\/guides\/([\w-]+)\/main\//);
      if (!guideMatch) continue;

      const guideName = guideMatch[1];
      const seenIncludedTargets = new Set<string>();
      for (const chunk of chunks) {
        STACK_SNIPPET_PATTERN.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = STACK_SNIPPET_PATTERN.exec(chunk.text)) !== null) {
          const snippetName = m[1];
          const targets = snippetByKey.get(`${guideName}/${snippetName}`) ?? [];
          for (const targetId of targets) {
            if (targetId === doc.id || seenIncludedTargets.has(targetId)) continue;
            seenIncludedTargets.add(targetId);
            db.upsertEdge({
              from_id: doc.id,
              to_id: targetId,
              relationship: 'INCLUDES',
              confidence: 0.95,
              source: 'help-doc-linker',
              metadata: { snippet_name: snippetName },
              detected_at: now,
            });
            snippetEdgesAdded++;
          }
        }
      }
    }
  });

  log.info(
    `Linked help docs: ${edgesAdded} DOCUMENTED_BY + ${crossRefEdgesAdded} EXPLAINED_BY + ${snippetEdgesAdded} INCLUDES (StackSnippet) edges`,
    'help-doc-linker complete'
  );
  return { edgesAdded, crossRefEdgesAdded, snippetEdgesAdded };
}
