import type { DB } from './db';
import {
  CLASSIFIER_TIMEOUT_MS,
  type OktanautConfig,
  errorMessage,
} from './config';
import { log } from './log';
import { classifyQuestion, type ClassifierResult } from './classifier';
import { sessionStart } from './tools/session-start';
import { search, type SearchInput } from './tools/search';
import { traverse, type TraverseInput } from './tools/traverse';
import { checkParity, type CheckParityInput } from './tools/check-parity';
import { fetchArticle, type FetchArticleInput } from './tools/fetch-article';
import { getBreakingChanges, type GetBreakingChangesInput } from './tools/get-breaking-changes';
import {
  SearchInputSchema,
  TraverseInputSchema,
  CheckParityInputSchema,
  FetchArticleInputSchema,
  GetBreakingChangesInputSchema,
  SEARCH_SOURCE_VALUES,
  SEARCH_LANGUAGE_VALUES,
  SEARCH_NODE_TYPE_VALUES,
  PLATFORM_VALUES,
  TRAVERSE_RELATIONSHIP_VALUES,
} from './validation';
import { validateToolResult, TOOL_OUTPUT_JSON_SCHEMAS, type ToolOutputName } from './tool-output';

interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations: ToolAnnotations;
}

interface ToolExecutionContext {
  db: DB;
  config: OktanautConfig;
}

export interface ToolExecutionResult {
  result: unknown;
  classifierResult: ClassifierResult | null;
}

interface ToolSpec extends ToolDefinition {
  parse: (args: unknown) => unknown;
  execute: (args: unknown, context: ToolExecutionContext) => Promise<ToolExecutionResult> | ToolExecutionResult;
}

const TOOL_SPECS: ToolSpec[] = [
  {
    name: 'session_start',
    title: 'Check Index Health',
    description: 'Returns index health and coverage. Call this first at the start of any Okta conversation — surfaces stale warnings and gaps before you search.',
    inputSchema: { type: 'object', properties: {}, required: [] },
    outputSchema: TOOL_OUTPUT_JSON_SCHEMAS.session_start,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    parse: () => undefined,
    execute: (_args, { db, config }) => ({
      result: sessionStart(db, config.enforcerMode),
      classifierResult: null,
    }),
  },
  {
    name: 'search',
    title: 'Search Okta Knowledge Graph',
    description: 'Search the Okta knowledge graph for SDK methods, API endpoints, Terraform fields, samples, and docs. Use short code-level tokens (2-3 words) for best results. Examples: search("tokenManager refresh"), search("E0000001"), search("okta_app_oauth"). Returns ranked results with confidence scores.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search terms — short code-level tokens, not full questions' },
        sources: { type: 'array', items: { type: 'string', enum: [...SEARCH_SOURCE_VALUES] }, description: 'Filter by source type' },
        language: { type: 'string', enum: [...SEARCH_LANGUAGE_VALUES], description: 'Filter results to a specific SDK language' },
        node_types: { type: 'array', items: { type: 'string', enum: [...SEARCH_NODE_TYPE_VALUES] }, description: 'Filter by node type' },
        limit: { type: 'number', description: 'Max results', default: 20, minimum: 1, maximum: 100 },
        offset: { type: 'number', description: 'Number of results to skip for pagination', default: 0, minimum: 0, maximum: 1000 },
        explain: { type: 'boolean', description: 'Include search scoring explanation in results (default false)' },
        platform: { type: 'string', enum: [...PLATFORM_VALUES], description: 'Platform context: "classic" or "oie"' },
      },
      required: ['query'],
    },
    outputSchema: TOOL_OUTPUT_JSON_SCHEMAS.search,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    parse: (args) => SearchInputSchema.parse(args),
    execute: async (args, { db, config }) => {
      const searchArgs = args as SearchInput;
      let classifierResult: ClassifierResult | null = null;

      try {
        classifierResult = await classifyQuestion(
          searchArgs.query,
          db,
          CLASSIFIER_TIMEOUT_MS,
          config,
        );
      } catch (err: unknown) {
        log.warn('Classifier error (continuing without re-ranking)', errorMessage(err));
      }

      return {
        result: search(db, { ...searchArgs, classifier: classifierResult }),
        classifierResult,
      };
    },
  },
  {
    name: 'traverse',
    title: 'Traverse Knowledge Graph',
    description: 'Follow relationships from a node to find connected SDK methods, endpoints, samples, and Terraform fields. Use after search to explore connections. Example: traverse("endpoint:PUT /api/v1/apps/{id}", direction="in") finds all SDK implementations.',
    inputSchema: {
      type: 'object',
      properties: {
        node_id: { type: 'string', description: 'Node ID from search results, or plain name to resolve' },
        relationship: { type: 'string', enum: [...TRAVERSE_RELATIONSHIP_VALUES], description: 'Filter to a specific relationship type' },
        direction: { type: 'string', enum: ['out', 'in', 'both'], description: 'Edge direction', default: 'out' },
        max_depth: { type: 'number', description: 'Max traversal depth', default: 3, minimum: 0, maximum: 5 },
        limit: { type: 'number', description: 'Max edges to return', default: 20, minimum: 1, maximum: 100 },
        offset: { type: 'number', description: 'Number of edges to skip for pagination', default: 0, minimum: 0, maximum: 1000 },
        filter_metadata: { type: 'object', description: 'Filter target nodes by metadata fields, e.g. { "language": "go" }' },
        platform: { type: 'string', enum: [...PLATFORM_VALUES], description: 'Platform context: "classic" or "oie"' },
      },
      required: ['node_id'],
    },
    outputSchema: TOOL_OUTPUT_JSON_SCHEMAS.traverse,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    parse: (args) => TraverseInputSchema.parse(args),
    execute: (args, { db }) => ({
      result: traverse(db, args as TraverseInput),
      classifierResult: null,
    }),
  },
  {
    name: 'check_parity',
    title: 'Check API Parity',
    description: 'Compare what the OpenAPI spec defines vs what the SDK and Terraform actually implement. Surfaces parity gaps. Example: check_parity("okta_app_oauth") or check_parity("PUT /api/v1/apps/{id}").',
    inputSchema: {
      type: 'object',
      properties: {
        identifier: { type: 'string', description: 'Endpoint, SDK method, or Terraform resource (e.g. okta_app_oauth)' },
      },
      required: ['identifier'],
    },
    outputSchema: TOOL_OUTPUT_JSON_SCHEMAS.check_parity,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    parse: (args) => CheckParityInputSchema.parse(args),
    execute: (args, { db }) => ({
      result: checkParity(db, args as CheckParityInput),
      classifierResult: null,
    }),
  },
  {
    name: 'fetch_article',
    title: 'Fetch Okta Article',
    description: 'Fetch and cache a web page from okta.com or github.com/okta/. Returns markdown with smart head+tail truncation. Cached for 3 days (7 days for SDK source files). If the file is already indexed, returns a pointer instead of re-fetching.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL from *.okta.com, github.com/okta/*, or raw.githubusercontent.com/okta/*' },
      },
      required: ['url'],
    },
    outputSchema: TOOL_OUTPUT_JSON_SCHEMAS.fetch_article,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    parse: (args) => FetchArticleInputSchema.parse(args),
    execute: async (args, { db, config }) => ({
      result: await fetchArticle(db, args as FetchArticleInput, config.allowedFetchDomains),
      classifierResult: null,
    }),
  },
  {
    name: 'get_breaking_changes',
    title: 'Get SDK Breaking Changes',
    description: 'List breaking changes for an SDK with migration notes. Queries BREAKS and REPLACED_BY edges from the knowledge graph. Example: get_breaking_changes("okta-sdk-java").',
    inputSchema: {
      type: 'object',
      properties: {
        sdk: { type: 'string', description: 'SDK name — e.g. okta-sdk-golang, okta-auth-js, terraform-provider-okta' },
        from_version: { type: 'string', description: 'Start version to filter changes (optional)' },
        to_version: { type: 'string', description: 'End version to filter changes (optional)' },
      },
      required: ['sdk'],
    },
    outputSchema: TOOL_OUTPUT_JSON_SCHEMAS.get_breaking_changes,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    parse: (args) => GetBreakingChangesInputSchema.parse(args),
    execute: async (args, { db }) => ({
      result: await getBreakingChanges(db, args as GetBreakingChangesInput),
      classifierResult: null,
    }),
  },
];

const TOOL_SPEC_BY_NAME = new Map(TOOL_SPECS.map((spec) => [spec.name, spec]));

export const TOOL_DEFINITIONS: ToolDefinition[] = TOOL_SPECS.map(({ parse: _parse, execute: _execute, ...definition }) => definition);

export async function executeTool(
  name: string,
  args: unknown,
  context: ToolExecutionContext,
): Promise<ToolExecutionResult> {
  const spec = TOOL_SPEC_BY_NAME.get(name);
  if (!spec) {
    throw new Error(`Unknown tool: ${name}`);
  }

  const parsedArgs = spec.parse(args);
  const execution = await spec.execute(parsedArgs, context);
  return {
    ...execution,
    result: validateToolResult(spec.name as ToolOutputName, execution.result),
  };
}
