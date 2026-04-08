/**
 * Centralized registry of all meta table keys used in Oktanaut.
 * Use these constants everywhere instead of raw strings.
 */
export const META = {
  SCHEMA_VERSION:           'schema_version',
  INDEX_MODE:               'index_mode',          // 'structural' | 'semantic' | 'semantic_in_progress'
  LAST_SUMMARIZER_STATUS:   'last_summarizer_run_status',
  LAST_INDEX:               'last_index',
  CHUNKS_NEEDS_REBUILD:     'chunks_needs_rebuild',
  LAST_REFRESH_SDK_REPOS:   'last_refresh_sdk_repos',
  LAST_REFRESH_OPENAPI:     'last_refresh_openapi',
  LAST_REFRESH_WEB_CRAWL:   'last_refresh_web_crawl',
  LAST_REPAIR:              'last_repair',
  LAST_REFRESH_ERROR:       'last_refresh_error',   // JSON: { source, message, at }
  LAST_REFRESH_SUMMARIES:   'last_refresh_summaries',
  REPAIR_IN_PROGRESS:       'repair_in_progress',   // '1' while startup repair is running
  OPENAPI_INDEXED_FAMILIES: 'openapi_indexed_families',
} as const;

export type MetaKey = typeof META[keyof typeof META];

export type IndexMode = 'structural' | 'semantic' | 'semantic_in_progress';

/**
 * Parse and validate index_mode from DB — defaults to 'structural' for unknown values.
 */
export function parseIndexMode(value: string | null): IndexMode {
  if (value === 'semantic' || value === 'semantic_in_progress') return value;
  return 'structural';
}
