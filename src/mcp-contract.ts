import type { DB } from './db';
import type { OktanautClientProfile } from './config';
import { META } from './meta';
import {
  CLAUDE_RESOURCE_DEFINITIONS,
  EXPOSED_SKILL_NAMES,
  GUIDE_RESOURCE_TEXT,
  readClaudeResourceContent,
} from './hosts/claude/mcp-resources';

export interface ResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface ResourceContent {
  uri: string;
  mimeType: string;
  text: string;
}

export interface PromptArgumentDefinition {
  name: string;
  description: string;
  required: boolean;
}

export interface PromptDefinition {
  name: string;
  description: string;
  arguments: PromptArgumentDefinition[];
}

type PromptArgs = Record<string, string | undefined> | undefined;

interface PromptTemplateDefinition extends PromptDefinition {
  buildText: (args: PromptArgs) => string;
}

export { EXPOSED_SKILL_NAMES, GUIDE_RESOURCE_TEXT } from './hosts/claude/mcp-resources';

const CORE_RESOURCE_DEFINITIONS: ResourceDefinition[] = [
  {
    uri: 'oktanaut://index-status',
    name: 'Oktanaut Index Status',
    description: 'Current knowledge graph stats: node/edge counts, last sync time, staleness, coverage.',
    mimeType: 'application/json',
  },
  {
    uri: 'oktanaut://components',
    name: 'Indexed SDK Components',
    description: 'List of all indexed Okta SDK and Terraform component names for query targeting.',
    mimeType: 'application/json',
  },
  {
    uri: 'oktanaut://coverage-manifest',
    name: 'Coverage Manifest',
    description: 'Every indexed repo with node count and last sync. Shows what IS and IS NOT in the knowledge graph.',
    mimeType: 'application/json',
  },
  {
    uri: 'oktanaut://gap-analysis',
    name: 'Gap Analysis',
    description: 'Node type coverage percentages and unknown query patterns. Identifies index gaps.',
    mimeType: 'application/json',
  },
];

const PROMPT_DEFINITIONS_INTERNAL: PromptTemplateDefinition[] = [
  {
    name: 'explain-error',
    description: 'Look up an Okta error code and explain the cause and fix',
    arguments: [
      { name: 'error_code', description: 'Okta error code (e.g., E0000001, E0000014)', required: true },
    ],
    buildText: (promptArgs) =>
      `Look up Okta error code "${promptArgs?.error_code}". Use the search tool to find it in the knowledge graph, then explain: (1) what causes this error, (2) which SDKs/APIs return it, (3) how to fix it. Cite sources.`,
  },
  {
    name: 'compare-sdks',
    description: 'Compare how two Okta SDKs implement a feature',
    arguments: [
      { name: 'feature', description: 'Feature to compare (e.g., "refresh tokens", "user creation")', required: true },
      { name: 'sdk1', description: 'First SDK (e.g., okta-sdk-golang)', required: true },
      { name: 'sdk2', description: 'Second SDK (e.g., okta-sdk-java)', required: true },
    ],
    buildText: (promptArgs) =>
      `Compare how "${promptArgs?.sdk1}" and "${promptArgs?.sdk2}" implement "${promptArgs?.feature}". Use search() first to find the relevant methods in each SDK, then use targeted traverse() only if you need connected endpoint, sample, or relationship evidence. Show code-level differences and recommend which to use.`,
  },
  {
    name: 'migration-guide',
    description: 'Show breaking changes and migration steps between SDK versions',
    arguments: [
      { name: 'sdk', description: 'SDK name (e.g., okta-auth-js, okta-sdk-java)', required: true },
      { name: 'from_version', description: 'Version upgrading from (optional)', required: false },
    ],
    buildText: (promptArgs) => {
      const versionClause = promptArgs?.from_version ? ` from version ${promptArgs.from_version}` : '';
      return `Show a migration guide for "${promptArgs?.sdk}"${versionClause}. Use get_breaking_changes to find all BREAKS and REPLACED_BY edges, then explain each breaking change with the fix. Include code examples where available.`;
    },
  },
  {
    name: 'terraform-check',
    description: 'Check if a Terraform resource supports a field and compare with the API',
    arguments: [
      { name: 'resource', description: 'Terraform resource or field (e.g., okta_app_oauth, refresh_token_rotation)', required: true },
    ],
    buildText: (promptArgs) =>
      `Check the Terraform resource "${promptArgs?.resource}" for API parity. Use check_parity() as the primary source, then use search() or targeted traverse() only if you need connected SDK or endpoint evidence. Report any gaps.`,
  },
  {
    name: 'build-implementation',
    description: 'Step-by-step guide to implement an Okta feature: auth flow, SDK integration, or Terraform setup',
    arguments: [
      { name: 'feature', description: 'What to build (e.g., "refresh token rotation", "SAML SSO", "MFA enrollment")', required: true },
      { name: 'language', description: 'Target language/framework (e.g., "golang", "java spring", "react")', required: false },
      { name: 'platform', description: 'OIE or Classic (default: OIE)', required: false },
    ],
    buildText: (promptArgs) => {
      const langClause = promptArgs?.language ? ` using ${promptArgs.language}` : '';
      const platformClause = promptArgs?.platform ? ` on ${promptArgs.platform}` : ' on OIE';
      return `Help me implement "${promptArgs?.feature}"${langClause}${platformClause}. Steps: (1) search() first for the auth pattern and primary docs, (2) use targeted traverse() only where you need connected endpoint, SDK, sample, or platform evidence, (3) use check_parity() for Terraform/API gaps when relevant, (4) give me a step-by-step implementation guide with code examples.`;
    },
  },
  {
    name: 'compare-behavior',
    description: 'Compare OIE vs Classic Engine behavior for a feature side-by-side',
    arguments: [
      { name: 'feature', description: 'Feature to compare (e.g., "MFA enrollment", "session management", "password recovery")', required: true },
    ],
    buildText: (promptArgs) =>
      `Compare OIE vs Classic Engine behavior for "${promptArgs?.feature}". Steps: (1) search() first for direct feature evidence, (2) use targeted traverse() with platform filters only where connected platform evidence is needed, (3) note any INCOMPATIBLE_WITH or ONLY_WORKS_IN edges, (4) summarize what works on both, what's OIE-only, and what's Classic-only.`,
  },
];

export const PROMPT_DEFINITIONS: PromptDefinition[] = PROMPT_DEFINITIONS_INTERNAL.map(({ buildText: _buildText, ...definition }) => definition);

export function listResources(clientProfile: OktanautClientProfile = 'claude'): ResourceDefinition[] {
  if (clientProfile === 'claude') {
    return [...CORE_RESOURCE_DEFINITIONS, ...CLAUDE_RESOURCE_DEFINITIONS];
  }
  return CORE_RESOURCE_DEFINITIONS;
}

function buildIndexStatusContent(db: DB, uri: string): ResourceContent {
  const stats = db.getStats();
  const sync = db.getLastSync();
  const staleEdges = db.getStaleEdgesCount();
  const mode = db.getMeta(META.INDEX_MODE) ?? 'structural';
  const hoursSinceSync = sync
    ? (Date.now() - new Date(sync.ran_at).getTime()) / 3600000
    : null;

  return {
    uri,
    mimeType: 'application/json',
    text: JSON.stringify({
      nodes: stats.nodes,
      edges: stats.edges,
      last_sync: sync?.ran_at ?? null,
      sync_type: sync?.type ?? null,
      stale: hoursSinceSync === null || hoursSinceSync > 24,
      hours_since_sync: hoursSinceSync === null ? null : Math.round(hoursSinceSync * 10) / 10,
      index_mode: mode,
      stale_edges: staleEdges,
    }),
  };
}

function buildComponentsContent(db: DB, uri: string): ResourceContent {
  const components = db.getComponentNames();
  return {
    uri,
    mimeType: 'application/json',
    text: JSON.stringify({ components, count: components.length }),
  };
}

function buildCoverageManifestContent(db: DB, uri: string): ResourceContent {
  const components = db.getComponentNames();
  const stats = db.getStats();
  const sync = db.getLastSync();
  const countsByComponent = db.queryAll<{ name: string; count: number }>(
    `SELECT COALESCE(
       CASE
         WHEN id LIKE 'file:%' THEN SUBSTR(id, 6, CASE WHEN INSTR(SUBSTR(id, 6), '/') > 0 THEN INSTR(SUBSTR(id, 6), '/') - 1 ELSE LENGTH(SUBSTR(id, 6)) END)
         WHEN id LIKE 'sdk:%' THEN SUBSTR(id, 5, CASE WHEN INSTR(SUBSTR(id, 5), ':') > 0 THEN INSTR(SUBSTR(id, 5), ':') - 1 ELSE LENGTH(SUBSTR(id, 5)) END)
         ELSE NULL
       END, 'unknown') as name,
       COUNT(*) as count
     FROM nodes
     WHERE id LIKE 'file:%' OR id LIKE 'sdk:%'
     GROUP BY name`,
    [],
  );
  const countMap = new Map(countsByComponent.map((row) => [row.name, row.count]));

  const componentData = components.map((name) => ({
    name,
    status: 'indexed' as const,
    node_count: countMap.get(name) ?? 0,
    last_sync: sync?.ran_at ?? null,
  }));

  return {
    uri,
    mimeType: 'application/json',
    text: JSON.stringify({
      indexed_repos: componentData,
      total_indexed: components.length,
      total_nodes: stats.nodes,
      total_edges: stats.edges,
      last_sync: sync?.ran_at ?? null,
    }),
  };
}

function buildGapAnalysisContent(db: DB, uri: string): ResourceContent {
  const components = db.getComponentNames();
  const stats = db.getStats();
  const unknownQueries = db.getTopUnknownQueries(20);
  const healthLog = db.getHealthLog(10);
  const nodeTypes = ['endpoint', 'sdk_method', 'tf_resource', 'tf_field',
    'sample_file', 'auth_pattern', 'error_code', 'help_doc', 'knowledge_article'] as const;

  const nodeTypeCounts = db.getNodeTypeCounts(nodeTypes);
  const nodeTypeCoverage = nodeTypes.map((type) => ({
    type,
    count: nodeTypeCounts.get(type) ?? 0,
  }));

  const unhealthyComponents = healthLog
    .filter((entry) => entry.status !== 'ok')
    .map((entry) => ({ source: entry.source, status: entry.status, error: entry.error }));

  return {
    uri,
    mimeType: 'application/json',
    text: JSON.stringify({
      indexed_component_count: components.length,
      node_type_coverage: nodeTypeCoverage,
      top_unknown_queries: unknownQueries,
      unhealthy_components: unhealthyComponents,
      total_nodes: stats.nodes,
      total_edges: stats.edges,
    }),
  };
}

export function readResourceContent(
  db: DB,
  uri: string,
  skills: Map<string, string>,
  clientProfile: OktanautClientProfile = 'claude',
): ResourceContent | null {
  if (uri === 'oktanaut://index-status') return buildIndexStatusContent(db, uri);
  if (uri === 'oktanaut://components') return buildComponentsContent(db, uri);
  if (uri === 'oktanaut://coverage-manifest') return buildCoverageManifestContent(db, uri);
  if (uri === 'oktanaut://gap-analysis') return buildGapAnalysisContent(db, uri);
  if (clientProfile === 'claude') {
    return readClaudeResourceContent(uri, skills);
  }
  return null;
}

export function listPrompts(): PromptDefinition[] {
  return PROMPT_DEFINITIONS;
}

export function getPrompt(name: string, promptArgs: PromptArgs): { messages: Array<{ role: 'user'; content: { type: 'text'; text: string } }> } | null {
  const prompt = PROMPT_DEFINITIONS_INTERNAL.find((definition) => definition.name === name);
  if (!prompt) return null;

  return {
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: prompt.buildText(promptArgs),
      },
    }],
  };
}
