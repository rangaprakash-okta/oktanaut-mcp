import { z } from 'zod';
import { MAX_INPUT_LENGTH } from './config';

export const SEARCH_SOURCE_VALUES = ['sdk', 'sample', 'terraform', 'openapi', 'help-doc'] as const;
export const SEARCH_LANGUAGE_VALUES = ['go', 'java', 'javascript', 'python', 'csharp'] as const;
export const PLATFORM_VALUES = ['oie', 'classic'] as const;
export const SEARCH_NODE_TYPE_VALUES = [
  'endpoint', 'sdk_method', 'tf_resource', 'tf_field',
  'sample_file', 'auth_pattern', 'error_code', 'auth_type',
  'help_doc', 'knowledge_article', 'breaking_change',
] as const;
export const TRAVERSE_RELATIONSHIP_VALUES = [
  'IMPLEMENTED_BY', 'WRAPPED_BY', 'DEMONSTRATED_BY', 'EXPLAINED_BY',
  'BREAKS', 'REPLACED_BY', 'INCOMPATIBLE_WITH', 'REQUIRES',
  'ONLY_WORKS_IN', 'CAUSES_ERROR', 'DOCUMENTED_BY', 'PARITY_GAP',
  'VERSION_ADDED', 'VERSION_REMOVED', 'UNDOCUMENTED', 'UNSUPPORTED',
  'TRIGGERS', 'CAUSES', 'AFFECTS', 'RECOMMENDED_FOR', 'PREFERRED_OVER',
  'DEPRECATED', 'INCLUDED_IN', 'INCLUDES', 'FIXES',
  'SUPPORTED_IN', 'SAME_AS',
] as const;

export const SearchInputSchema = z.object({
  query: z.string().min(1).max(MAX_INPUT_LENGTH),
  sources: z.array(z.enum(SEARCH_SOURCE_VALUES)).optional(),
  language: z.enum(SEARCH_LANGUAGE_VALUES).optional(),
  node_types: z.array(z.enum(SEARCH_NODE_TYPE_VALUES)).optional(),
  limit: z.number().int().min(1).max(100).optional().default(20),
  offset: z.number().int().min(0).max(1000).optional().default(0),
  explain: z.boolean().optional(),
  platform: z.enum(PLATFORM_VALUES).optional(),
}).strict();

export const TraverseInputSchema = z.object({
  node_id: z.string().min(1).max(MAX_INPUT_LENGTH),
  relationship: z.enum(TRAVERSE_RELATIONSHIP_VALUES).optional(),
  direction: z.enum(['out', 'in', 'both']).optional().default('out'),
  max_depth: z.number().int().min(0).max(5).optional().default(3),
  limit: z.number().int().min(1).max(100).optional().default(20),
  offset: z.number().int().min(0).max(1000).optional().default(0),
  filter_metadata: z.record(z.string(), z.string()).optional(),
  platform: z.enum(PLATFORM_VALUES).optional(),
}).strict();

export const CheckParityInputSchema = z.object({
  identifier: z.string().min(1).max(MAX_INPUT_LENGTH),
}).strict();

export const FetchArticleInputSchema = z.object({
  url: z.string().url().max(2000),
}).strict();

export const GetBreakingChangesInputSchema = z.object({
  sdk: z.string().min(1).max(200),
  from_version: z.string().max(50).optional(),
  to_version: z.string().max(50).optional(),
}).strict();
