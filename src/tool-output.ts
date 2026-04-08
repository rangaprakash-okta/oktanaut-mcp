import { z } from 'zod';
import { OktanautError } from './errors';
import { PLATFORM_VALUES } from './validation';

const SEARCH_VERDICT_VALUES = ['CONFIRMED', 'PROBABLE', 'UNDOCUMENTED', 'UNKNOWN'] as const;
const TRAVERSE_VERDICT_VALUES = ['CONFIRMED', 'PROBABLE', 'UNDOCUMENTED', 'UNKNOWN'] as const;
const PARITY_VERDICT_VALUES = ['CONFIRMED', 'PROBABLE', 'UNKNOWN'] as const;
const FETCH_VERDICT_VALUES = ['CONFIRMED', 'UNSUPPORTED', 'UNKNOWN', 'TIMEOUT'] as const;
const BREAKING_CHANGES_VERDICT_VALUES = ['CONFIRMED', 'UNKNOWN'] as const;
const SESSION_START_VERDICT_VALUES = ['CONFIRMED', 'PROBABLE'] as const;

const platformContextSchema = z.object({
  detected: z.enum(PLATFORM_VALUES).nullable(),
  signal: z.string(),
  oie_only_count: z.number().int().nonnegative(),
  classic_only_count: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
}).passthrough();

const searchResultSchema = z.object({
  results: z.array(z.object({
    node_id: z.string(),
    name: z.string(),
    type: z.string(),
    source: z.string(),
    snippet: z.string(),
    confidence: z.number(),
    url: z.string().optional(),
    rank: z.number(),
  }).passthrough()),
  verdict: z.enum(SEARCH_VERDICT_VALUES),
  topConfidence: z.number(),
  result_count: z.number().int().nonnegative(),
  total_available: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  has_more: z.boolean(),
  next_offset: z.number().int().nonnegative().optional(),
  coverage: z.array(z.string()),
  gaps: z.array(z.string()),
  index_version: z.string(),
  explain: z.object({
    classifier: z.object({
      components: z.array(z.string()),
      intent: z.string(),
      confidence: z.number(),
      scope: z.enum(['hard', 'soft', 'none']),
      timed_out: z.boolean().optional(),
    }).nullable(),
    tier_breakdown: z.array(z.object({
      tier: z.union([z.literal(1), z.literal(2)]),
      node_id: z.string(),
      score: z.number(),
      matched: z.string(),
    }).passthrough()),
    blend_weights: z.object({
      tier1: z.number(),
      tier2: z.number(),
    }).passthrough(),
    gaps: z.array(z.string()),
  }).passthrough().optional(),
  platform_context: platformContextSchema.optional(),
}).passthrough();

const traverseResultSchema = z.object({
  origin: z.object({
    id: z.string(),
    name: z.string(),
    type: z.string(),
  }).nullable(),
  edges: z.array(z.object({
    relationship: z.string(),
    target_node: z.object({
      id: z.string(),
      name: z.string(),
      type: z.string(),
      source: z.string(),
    }).passthrough(),
    confidence: z.number(),
    source: z.string(),
    statement: z.string().optional(),
  }).passthrough()),
  verdict: z.enum(TRAVERSE_VERDICT_VALUES),
  path_length: z.number().int().nonnegative(),
  total_available: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  truncated: z.boolean(),
  next_offset: z.number().int().nonnegative().optional(),
  index_version: z.string(),
  platform_context: platformContextSchema.optional(),
}).passthrough();

const checkParityResultSchema = z.object({
  node: z.object({
    id: z.string(),
    name: z.string(),
    type: z.string(),
  }).nullable(),
  spec_definition: z.object({
    relationship: z.string(),
    confidence: z.number(),
    source: z.string(),
  }).nullable(),
  sdk_implementations: z.array(z.object({
    relationship: z.string(),
    target: z.string(),
    confidence: z.number(),
    source: z.string(),
  }).passthrough()),
  terraform_exposure: z.array(z.object({
    relationship: z.string(),
    target: z.string(),
    confidence: z.number(),
    source: z.string(),
  }).passthrough()),
  parity_gaps: z.array(z.object({
    relationship: z.string(),
    target: z.string(),
    confidence: z.number(),
    source: z.string(),
    statement: z.string().optional(),
  }).passthrough()),
  identifier: z.string(),
  verdict: z.enum(PARITY_VERDICT_VALUES),
  summary: z.string(),
  index_version: z.string(),
}).passthrough();

const fetchArticleResultSchema = z.object({
  markdown: z.string(),
  url: z.string().url(),
  cached: z.boolean(),
  stale: z.boolean(),
  truncated: z.boolean(),
  full_length: z.number().int().nonnegative().optional(),
  crawled_at: z.string(),
  verdict: z.enum(FETCH_VERDICT_VALUES),
  already_indexed: z.boolean().optional(),
  indexed_node_id: z.string().optional(),
  index_version: z.string(),
}).passthrough();

const getBreakingChangesResultSchema = z.object({
  sdk: z.string(),
  changes: z.array(z.object({
    relationship: z.enum(['BREAKS', 'REPLACED_BY']),
    affected: z.string(),
    replacement: z.string().optional(),
    version: z.string(),
    confidence: z.number(),
    source: z.string(),
    statement: z.string().optional(),
    migration_docs: z.array(z.object({
      type: z.string(),
      url: z.string(),
      title: z.string().optional(),
    }).passthrough()),
  }).passthrough()),
  verdict: z.enum(BREAKING_CHANGES_VERDICT_VALUES),
  version_range_searched: z.string(),
  index_version: z.string(),
}).passthrough();

const sessionStartResultSchema = z.object({
  db_stats: z.object({
    nodes: z.number().int().nonnegative(),
    edges: z.number().int().nonnegative(),
    last_sync: z.string().nullable(),
    last_crawl: z.string().nullable(),
  }).passthrough(),
  stale: z.boolean(),
  stale_edges_count: z.number().int().nonnegative(),
  top_gaps: z.array(z.object({
    query: z.string(),
    count: z.number().int().nonnegative(),
  }).passthrough()),
  coverage: z.object({
    sdks: z.array(z.string()),
    specs: z.array(z.string()),
    missing: z.array(z.string()),
    sdk_family_count: z.number().int().nonnegative().optional(),
    canonical_sdk_method_count: z.number().int().nonnegative().optional(),
    endpoint_count: z.number().int().nonnegative().optional(),
    endpoint_chunk_pct: z.number().int().nonnegative().optional(),
    indexed_spec_family_count: z.number().int().nonnegative().optional(),
    repo_spec_count: z.number().int().nonnegative().optional(),
    parity_gap_count: z.number().int().nonnegative().optional(),
    manifest_gap_count: z.number().int().nonnegative().optional(),
  }).passthrough(),
  components: z.array(z.string()),
  message: z.string(),
  verdict: z.enum(SESSION_START_VERDICT_VALUES),
  index_version: z.string(),
}).passthrough();

export const TOOL_OUTPUT_SCHEMAS = {
  search: searchResultSchema,
  traverse: traverseResultSchema,
  check_parity: checkParityResultSchema,
  fetch_article: fetchArticleResultSchema,
  get_breaking_changes: getBreakingChangesResultSchema,
  session_start: sessionStartResultSchema,
} as const;

export type ToolOutputName = keyof typeof TOOL_OUTPUT_SCHEMAS;
export type ToolOutputResult<TName extends ToolOutputName> = z.infer<(typeof TOOL_OUTPUT_SCHEMAS)[TName]>;
export type SearchToolOutput = z.infer<typeof searchResultSchema>;
export type TraverseToolOutput = z.infer<typeof traverseResultSchema>;
export type CheckParityToolOutput = z.infer<typeof checkParityResultSchema>;
export type FetchArticleToolOutput = z.infer<typeof fetchArticleResultSchema>;
export type GetBreakingChangesToolOutput = z.infer<typeof getBreakingChangesResultSchema>;
export type SessionStartToolOutput = z.infer<typeof sessionStartResultSchema>;

/**
 * Lightweight JSON Schema summaries for MCP ListTools outputSchema.
 * Describes the top-level response shape so clients know what to expect.
 */
export const TOOL_OUTPUT_JSON_SCHEMAS: Record<ToolOutputName, Record<string, unknown>> = {
  search: {
    type: 'object',
    properties: {
      results: { type: 'array', description: 'Ranked search results with confidence scores' },
      verdict: { type: 'string', enum: ['CONFIRMED', 'PROBABLE', 'UNDOCUMENTED', 'UNKNOWN'] },
      topConfidence: { type: 'number' },
      result_count: { type: 'number', description: 'Number of results returned' },
      total_available: { type: 'number', description: 'Total results available before pagination' },
      limit: { type: 'number', description: 'Limit that was applied' },
      offset: { type: 'number', description: 'Offset applied to results' },
      has_more: { type: 'boolean', description: 'Whether more results exist beyond the current page' },
      next_offset: { type: 'number', description: 'Offset for the next page (present when has_more is true)' },
      coverage: { type: 'array', items: { type: 'string' } },
      gaps: { type: 'array', items: { type: 'string' } },
      index_version: { type: 'string' },
    },
  },
  traverse: {
    type: 'object',
    properties: {
      origin: { type: 'object', description: 'The starting node', nullable: true },
      edges: { type: 'array', description: 'Connected edges with target nodes and confidence' },
      verdict: { type: 'string', enum: ['CONFIRMED', 'PROBABLE', 'UNDOCUMENTED', 'UNKNOWN'] },
      path_length: { type: 'number' },
      total_available: { type: 'number', description: 'Total edges available before pagination' },
      offset: { type: 'number', description: 'Offset applied to edges' },
      truncated: { type: 'boolean' },
      next_offset: { type: 'number', description: 'Offset for the next page (present when truncated is true)' },
      index_version: { type: 'string' },
    },
  },
  check_parity: {
    type: 'object',
    properties: {
      node: { type: 'object', nullable: true },
      spec_definition: { type: 'object', nullable: true },
      sdk_implementations: { type: 'array' },
      terraform_exposure: { type: 'array' },
      parity_gaps: { type: 'array', description: 'API features missing from SDK or Terraform' },
      verdict: { type: 'string', enum: ['CONFIRMED', 'PROBABLE', 'UNKNOWN'] },
      summary: { type: 'string' },
      index_version: { type: 'string' },
    },
  },
  fetch_article: {
    type: 'object',
    properties: {
      markdown: { type: 'string', description: 'Article content in markdown' },
      url: { type: 'string' },
      cached: { type: 'boolean' },
      stale: { type: 'boolean' },
      truncated: { type: 'boolean' },
      verdict: { type: 'string', enum: ['CONFIRMED', 'UNSUPPORTED', 'UNKNOWN', 'TIMEOUT'] },
      index_version: { type: 'string' },
    },
  },
  get_breaking_changes: {
    type: 'object',
    properties: {
      sdk: { type: 'string' },
      changes: { type: 'array', description: 'Breaking changes with migration notes' },
      verdict: { type: 'string', enum: ['CONFIRMED', 'UNKNOWN'] },
      version_range_searched: { type: 'string' },
      index_version: { type: 'string' },
    },
  },
  session_start: {
    type: 'object',
    properties: {
      db_stats: { type: 'object', description: 'Node/edge counts and sync timestamps' },
      stale: { type: 'boolean' },
      coverage: { type: 'object', description: 'SDK and spec coverage breakdown' },
      components: { type: 'array', items: { type: 'string' } },
      message: { type: 'string' },
      verdict: { type: 'string', enum: ['CONFIRMED', 'PROBABLE'] },
      index_version: { type: 'string' },
    },
  },
};

export function validateToolResult<TName extends ToolOutputName>(
  toolName: TName,
  result: unknown,
): ToolOutputResult<TName> {
  const schema = TOOL_OUTPUT_SCHEMAS[toolName];
  const parsed = schema.safeParse(result);

  if (!parsed.success) {
    throw new OktanautError(
      'INVALID_TOOL_OUTPUT',
      `Tool "${toolName}" returned invalid output`,
      {
        publicMessage: `Internal response validation failed for ${toolName}.`,
        details: {
          tool: toolName,
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      },
    );
  }

  return parsed.data as ToolOutputResult<TName>;
}
